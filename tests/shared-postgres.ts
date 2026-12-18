// Runs the native PostgreSQL tests against one cluster for the whole run (CI cost, 18 December 2026).
// Usage: tsx tests/shared-postgres.ts <the usual tsx --test arguments and files>
// Starts a disposable cluster, migrates a template database "pz_migrated" once, runs
// `tsx --test` with PZ_TEST_SHARED_POSTGRES_URL set (testDatabase() then copies the template
// for every test), and always stops and deletes the cluster afterwards.
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import EmbeddedPostgres from "embedded-postgres";
import pg from "pg";
import { migrate } from "../server/db/migrate.js";
import { initdbFlags } from "./database.js";

const freePort=()=>new Promise<number>((resolve,reject)=>{
  const socket=createServer();
  socket.once("error",reject);
  socket.listen(0,"127.0.0.1",()=>{const a=socket.address();socket.close(()=>typeof a==="object"&&a?resolve(a.port):reject(new Error("No available test port")));});
});

const directory=await mkdtemp(join(tmpdir(),"pz-v2-shared-"));
const port=await freePort();
const postgres=new EmbeddedPostgres({
  databaseDir:join(directory,"db"),port,user:"postgres",password:"isolated-test-only",persistent:false,
  authMethod:"scram-sha-256",postgresFlags:["-h","127.0.0.1"],initdbFlags,onLog:()=>{},onError:(message)=>console.error(message),
});
let code=1;
try{
  await postgres.initialise();
  await postgres.start();
  const admin=`postgresql://postgres:isolated-test-only@127.0.0.1:${port}/postgres`;
  const started=Date.now();
  await postgres.createDatabase("pz_migrated");
  const pool=new pg.Pool({connectionString:admin.replace(/\/postgres$/,"/pz_migrated"),max:5});
  try{await migrate(pool);}finally{await pool.end();}
  console.log(`Shared test database migrated once in ${Date.now()-started} ms.`);
  code=await new Promise<number>((resolve)=>{
    const child=spawn(process.execPath,[...process.execArgv,"--test",...process.argv.slice(2)],{stdio:"inherit",env:{...process.env,PZ_TEST_SHARED_POSTGRES_URL:admin}});
    child.on("exit",(exit,signal)=>resolve(exit??(signal?1:0)));
  });
}catch(error){
  console.error(error);
}finally{
  await postgres.stop().catch(()=>{});
  await rm(directory,{recursive:true,force:true}).catch(()=>{});
}
process.exit(code);
