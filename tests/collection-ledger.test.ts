import { tag } from './setup.ts';
import { beijingDate, beijingAt, addDays } from '@aihot/contracts/time';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import http from 'node:http';
import { after, test } from 'node:test';
import { config } from '@aihot/backend/config';
import { sql, closeDb } from '@aihot/backend/db';
import { stopBoss } from '@aihot/backend/jobs/queue';
import { updateSource } from '@aihot/backend/admin/sources';
import { collectionTask, pruneCollectionLedger } from '@aihot/backend/sources/ledger';
import { collectSource, scheduleDueSources } from '@aihot/backend/sources/collect';
const id = `ledger-${tag()}`;
const originalDay=addDays(beijingDate(new Date()),-2);
const originalDue=beijingAt(originalDay,"23:59");
let broken = true;
let release: (()=>void) | undefined;
let arrived: (()=>void) | undefined;
const server = http.createServer(async (req, res) => {
  if (req.url === "/held") { arrived?.(); await new Promise<void>(resolve => { release=resolve; }); }
  if (req.url === "/list") {
    res.writeHead(200,{"content-type":"text/html"});
    res.end(`<html><body><li><a href="http://127.0.0.1:${(server.address() as {port:number}).port}/detail">Pending detail</a></li></body></html>`);
    return;
  }
  res.writeHead(broken ? 503 : 200, { 'content-type': 'application/rss+xml' });
  res.end('<rss version="2.0"><channel><title>Empty feed</title></channel></rss>');
});
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
config.allowPrivateNetworkFetch = true;
after(async () => { await new Promise<void>(resolve => server.close(() => resolve())); await stopBoss(); await closeDb(); });
test('original Beijing day survives concurrent dispatch and retry; manual success cannot discharge it', async () => {
  await sql`UPDATE sources SET enabled=false`;
  await sql`INSERT INTO sources(id,name,kind,config,next_fetch_at,interval_minutes) VALUES
    (${id},'Ledger','rss',${sql.json({ feedUrl: `http://127.0.0.1:${(server.address() as {port:number}).port}` })},${originalDue},1440)`;
  await Promise.all([scheduleDueSources(), scheduleDueSources()]);
  const tasks = await sql`SELECT * FROM collection_tasks WHERE source_id=${id}`;
  assert.equal(tasks.length, 1);
  const task = tasks[0]!;
  const [queued] = await sql`SELECT data FROM pgboss.job WHERE name='sources.fetch' AND data->>'sourceId'=${id} ORDER BY created_on LIMIT 1`;
  assert.equal(queued!.data.collectionTaskId,task.id);
  assert.equal(task.due_at.toISOString(), originalDue.toISOString());
  assert.equal((await sql`SELECT beijing_day::text AS day FROM collection_tasks WHERE id=${task.id}`)[0]!.day, originalDay);
  assert.equal((await collectSource(id, { collectionTaskId: task.id })).status, 'failed');
  await sql`UPDATE sources SET next_fetch_at=now()-interval '1 minute' WHERE id=${id}`;
  await scheduleDueSources();
  assert.equal((await sql`SELECT * FROM collection_tasks WHERE source_id=${id}`).length, 1);
  broken = false;
  const [scheduled]=await sql`SELECT next_fetch_at FROM sources WHERE id=${id}`;
  assert.equal((await collectSource(id)).status, 'ok');
  assert.equal((await sql`SELECT next_fetch_at FROM sources WHERE id=${id}`)[0]!.next_fetch_at.getTime(),scheduled!.next_fetch_at.getTime(),'manual success preserves scheduled due/backoff');
  assert.equal((await sql`SELECT completed_at FROM collection_tasks WHERE id=${task.id}`)[0]!.completed_at, null);
  assert.equal((await collectSource(id, { collectionTaskId: task.id })).status, 'ok');
  const runs = await sql`SELECT origin,collection_task_id,status FROM fetch_runs WHERE source_id=${id} ORDER BY id`;
  assert.deepEqual(runs.map(r=>[r.origin,r.collection_task_id,r.status]), [['scheduled',task.id,'failed'],['manual',null,'ok'],['scheduled',task.id,'ok']]);
  assert.ok((await sql`SELECT completed_at FROM collection_tasks WHERE id=${task.id}`)[0]!.completed_at);
  const [next] = await sql`SELECT t.due_at,s.next_fetch_at FROM sources s JOIN collection_tasks t ON t.id=s.scheduled_collection_task_id WHERE s.id=${id}`;
  assert.equal(next!.due_at.getTime(),next!.next_fetch_at.getTime(),'next distinct occurrence survives worker downtime');
  assert.ok(next!.due_at > new Date());
  assert.equal((await collectSource(id, { collectionTaskId: task.id })).status, 'skipped');
});
test('pause, resume and not-due plans are preserved', async () => {
  await sql`UPDATE sources SET enabled=false WHERE id=${id}`;
  await scheduleDueSources();
  await sql`UPDATE sources SET enabled=true,next_fetch_at='2100-01-01T00:00:00Z' WHERE id=${id}`;
  await scheduleDueSources();
  const plans = await sql`SELECT enabled,next_fetch_at FROM collection_plan_events WHERE source_id=${id} ORDER BY id`;
  assert.deepEqual(plans.slice(-2).map(p=>p.enabled),[false,true]);
  assert.equal(plans.at(-1)!.next_fetch_at.toISOString().slice(0,10),'2100-01-01');
});


test('detail backlog retains its original obligation while the next normal occurrence is separately planned', async () => {
  const sourceId=`${id}-details`;
  await sql`UPDATE sources SET enabled=false`;
  await sql`INSERT INTO sources(id,name,kind,config,next_fetch_at,interval_minutes,site_fulltext)
    VALUES (${sourceId},'Detail debt','web_list',${sql.json({url:`http://127.0.0.1:${(server.address() as {port:number}).port}/list`,itemSelector:'li',titleSelector:'a',detail:{maxFetches:0,publishedAtSelector:'time'}})},now()-interval '1 minute',1440,false)`;
  await scheduleDueSources();
  const [first]=await sql`SELECT * FROM collection_tasks WHERE source_id=${sourceId}`;
  assert.equal((await collectSource(sourceId,{collectionTaskId:first!.id})).status,'ok');
  const tasks=await sql`SELECT * FROM collection_tasks WHERE source_id=${sourceId} ORDER BY id`;
  assert.equal(tasks.length,2);
  assert.equal(tasks[0]!.completed_at,null,'listing success does not pretend detail debt finished');
  assert.equal(tasks[1]!.retry_root_id,first!.id);
  assert.ok(tasks[1]!.due_at>tasks[0]!.due_at);
  const [attempt]=await sql`SELECT detail,finished_at FROM fetch_runs WHERE collection_task_id=${first!.id}`;
  assert.equal(attempt!.detail.detailPending,1);
  assert.ok(attempt!.finished_at);
});

test('concurrent delivery fetches once and pause/resume records the exact operator transition',async()=>{
  const sourceId=`${id}-held`;
  await sql`UPDATE sources SET enabled=false`;
  await sql`INSERT INTO sources(id,name,kind,config,next_fetch_at) VALUES (${sourceId},'Held','rss',${sql.json({feedUrl:`http://127.0.0.1:${(server.address() as {port:number}).port}/held`})},now()-interval '1 minute')`;
  await scheduleDueSources();
  const [task]=await sql`SELECT * FROM collection_tasks WHERE source_id=${sourceId}`;
  const hit=new Promise<void>(resolve=>{arrived=resolve;});
  const running=collectSource(sourceId,{collectionTaskId:task!.id});
  await hit;
  try { assert.equal((await collectSource(sourceId,{collectionTaskId:task!.id})).status,'skipped'); }
  finally { release!(); }
  assert.equal((await running).status,'ok');
  const [before]=await sql`SELECT updated_at FROM sources WHERE id=${sourceId}`;
  const paused=await updateSource(sourceId,{patch:{enabled:false},version:before!.updated_at.toISOString()},'test');
  const [future]=await sql`SELECT cancelled_at FROM collection_tasks WHERE source_id=${sourceId} ORDER BY id DESC LIMIT 1`;
  assert.ok(future!.cancelled_at,'pausing before due cancels that future obligation');
  await updateSource(sourceId,{patch:{enabled:true},version:paused!.updated_at.toISOString()},'test');
  await scheduleDueSources();
  const events=await sql`SELECT enabled,plan FROM collection_plan_events WHERE source_id=${sourceId} ORDER BY id`;
  assert.ok(events.some(p=>!p.enabled));
  assert.equal(events.at(-1)!.enabled,true);
  assert.equal(JSON.stringify(events).includes('feedUrl'),false,'config secrets and URLs are not persisted');
  assert.equal((await sql`SELECT count(*)::int AS n FROM fetch_runs WHERE collection_task_id=${task!.id}`)[0]!.n,1);
});

test('retention preserves existing attempts and open debt',async()=>{
  const [before]=await sql`SELECT count(*)::int AS n FROM fetch_runs`;
  await pruneCollectionLedger(new Date('2200-01-01T00:00:00Z'));
  assert.equal((await sql`SELECT count(*)::int AS n FROM fetch_runs`)[0]!.n,before!.n);
  assert.ok((await sql`SELECT 1 FROM collection_tasks WHERE completed_at IS NULL AND cancelled_at IS NULL`).length);
});


test('pause during an in-flight scheduled fetch does not create a new occurrence after success',async()=>{
  const sourceId=`${id}-pause-flight`;
  await sql`UPDATE sources SET enabled=false`;
  await sql`INSERT INTO sources(id,name,kind,config,next_fetch_at) VALUES (${sourceId},'Pause flight','rss',${sql.json({feedUrl:`http://127.0.0.1:${(server.address() as {port:number}).port}/held`})},now()-interval '1 minute')`;
  await scheduleDueSources();
  const [task]=await sql`SELECT * FROM collection_tasks WHERE source_id=${sourceId}`;
  const hit=new Promise<void>(resolve=>{arrived=resolve;});
  const running=collectSource(sourceId,{collectionTaskId:task!.id});
  await hit;
  try {
    const [source]=await sql`SELECT updated_at FROM sources WHERE id=${sourceId}`;
    await updateSource(sourceId,{patch:{enabled:false},version:source!.updated_at.toISOString()},'test');
  } finally { release!(); }
  assert.equal((await running).status,'ok');
  assert.equal((await sql`SELECT count(*)::int AS n FROM collection_tasks WHERE source_id=${sourceId}`)[0]!.n,1);
  assert.equal((await sql`SELECT scheduled_collection_task_id FROM sources WHERE id=${sourceId}`)[0]!.scheduled_collection_task_id,null);
});


test('shared Beijing calendar conversion preserves exact PostgreSQL due microseconds across midnight',async()=>{
  const cases=[
    {suffix:'before-midnight',due:`${originalDay}T23:59:59.999999+08:00`,day:originalDay},
    {suffix:'after-midnight',due:`${addDays(originalDay,1)}T00:00:00.000001+08:00`,day:addDays(originalDay,1)},
  ];
  for (const sample of cases) {
    const sourceId=`${id}-${sample.suffix}`;
    await sql`INSERT INTO sources(id,name,kind,next_fetch_at) VALUES (${sourceId},'Exact due','rss',${sample.due}::timestamptz)`;
    await sql.begin(async tx=>{
      await tx`SET LOCAL TIME ZONE 'America/Los_Angeles'`;
      await tx`SELECT id FROM sources WHERE id=${sourceId} FOR UPDATE`;
      const taskId=await collectionTask(tx,sourceId);
      const [task]=await tx`SELECT due_at=${sample.due}::timestamptz AS exact,beijing_day::text AS day,due_known FROM collection_tasks WHERE id=${taskId}`;
      assert.equal(task!.exact,true,'JavaScript millisecond timestamps must not replace the original microseconds');
      assert.equal(task!.day,sample.day);
      assert.equal(task!.due_known,true);
    });
  }
});

test('NULL original due captures one precise database instant and remains explicitly unknown',async()=>{
  const sourceId=`${id}-unknown-due`;
  await sql`INSERT INTO sources(id,name,kind,next_fetch_at) VALUES (${sourceId},'Unknown due','rss',NULL)`;
  await sql.begin(async tx=>{
    await tx`SELECT id FROM sources WHERE id=${sourceId} FOR UPDATE`;
    const [clock]=await tx`SELECT now() AS instant,now()::text AS exact`;
    const taskId=await collectionTask(tx,sourceId);
    const [task]=await tx`SELECT due_at=${clock!.exact}::timestamptz AS exact,beijing_day::text AS day,due_known FROM collection_tasks WHERE id=${taskId}`;
    assert.equal(task!.exact,true);
    assert.equal(task!.day,beijingDate(clock!.instant));
    assert.equal(task!.due_known,false);
  });
});

test('targeted scheduled-task recovery queues once, preserves due/backoff, audits and rejects unsafe targets',async()=>{
  const { recoverCollectionTask } = await import('@aihot/backend/operations/collection-recovery');
  const sourceId=`${id}-targeted-recovery`;
  await sql`INSERT INTO sources(id,name,kind,config,next_fetch_at) VALUES (${sourceId},'Recovery fixture','rss',${sql.json({feedUrl:`http://127.0.0.1:${(server.address() as {port:number}).port}`})},now()-interval '3 days')`;
  const taskId=await sql.begin(async tx=>{
    await tx`SELECT id FROM sources WHERE id=${sourceId} FOR UPDATE`;
    return collectionTask(tx,sourceId);
  });
  await sql`UPDATE sources SET next_fetch_at=now()+interval '6 hours' WHERE id=${sourceId}`;
  const [schedule]=await sql`SELECT next_fetch_at FROM sources WHERE id=${sourceId}`;
  const inspected=JSON.parse(execFileSync(process.execPath,[fileURLToPath(new URL('../scripts/recover-collection.ts',import.meta.url)),'--task',String(taskId)],{encoding:'utf8'}));
  assert.equal(inspected.apply,false);
  assert.equal(inspected.taskId,taskId);
  assert.equal((await sql`SELECT count(*)::int AS n FROM pgboss.job WHERE data->>'sourceId'=${sourceId}`)[0]!.n,0,'CLI is read-only without --apply');
  await assert.rejects(recoverCollectionTask(taskId,{reason:''},'test'),/reason/);
  const recovered=await recoverCollectionTask(taskId,{reason:'fixed local fixture'},'test');
  assert.equal(recovered?.queued,true);
  assert.equal((await recoverCollectionTask(taskId,{reason:'repeat'},'test'))?.queued,false);
  assert.equal((await sql`SELECT next_fetch_at FROM sources WHERE id=${sourceId}`)[0]!.next_fetch_at.getTime(),schedule!.next_fetch_at.getTime());
  const [job]=await sql`SELECT data FROM pgboss.job WHERE name='sources.fetch' AND data->>'sourceId'=${sourceId}`;
  assert.equal(job!.data.collectionTaskId,taskId);
  assert.equal(job!.data.force,undefined);
  assert.equal((await sql`SELECT count(*)::int AS n FROM audit_log WHERE action='collection.recover' AND subject=${`collection-task:${taskId}`}`)[0]!.n,1);
  broken=false;
  assert.equal((await collectSource(sourceId,{collectionTaskId:taskId})).status,'ok');
  assert.equal((await recoverCollectionTask(taskId,{reason:'already done'},'test'))?.queued,false);
  const [next]=await sql`SELECT scheduled_collection_task_id FROM sources WHERE id=${sourceId}`;
  await assert.rejects(recoverCollectionTask(next!.scheduled_collection_task_id,{reason:'not due'},'test'),/not due/);
  await sql`UPDATE sources SET enabled=false WHERE id=${sourceId}`;
  await assert.rejects(recoverCollectionTask(next!.scheduled_collection_task_id,{reason:'paused'},'test'),/paused/);
});


test('a recovery audit failure rolls back its job and disabling collection prevents an enqueue',async()=>{
  const {recoverCollectionTask}=await import('@aihot/backend/operations/collection-recovery');
  const sourceId=`${id}-recovery-atomic`;
  await sql`INSERT INTO sources(id,name,kind,next_fetch_at) VALUES (${sourceId},'Atomic recovery','rss',now()-interval '1 hour')`;
  const taskId=await sql.begin(async tx=>{ await tx`SELECT id FROM sources WHERE id=${sourceId} FOR UPDATE`; return collectionTask(tx,sourceId); });
  await sql.unsafe(`CREATE FUNCTION reject_collection_recovery_audit() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF NEW.action='collection.recover' THEN RAISE EXCEPTION 'fixture recovery audit failed'; END IF; RETURN NEW; END $$`);
  await sql`CREATE TRIGGER reject_collection_recovery_audit BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION reject_collection_recovery_audit()`;
  try {
    await assert.rejects(recoverCollectionTask(taskId,{reason:'atomic fixture'},'test'),/fixture recovery audit failed/);
    assert.equal((await sql`SELECT count(*)::int AS n FROM pgboss.job WHERE data->>'sourceId'=${sourceId}`)[0]!.n,0);
  } finally { await sql`DROP TRIGGER reject_collection_recovery_audit ON audit_log`; await sql`DROP FUNCTION reject_collection_recovery_audit()`; }
  const previous=process.env.COLLECT_ENABLED;
  process.env.COLLECT_ENABLED='false';
  try { await assert.rejects(recoverCollectionTask(taskId,{reason:'disabled fixture'},'test'),/disabled/); }
  finally { if(previous===undefined) delete process.env.COLLECT_ENABLED; else process.env.COLLECT_ENABLED=previous; }
});
