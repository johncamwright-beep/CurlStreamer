import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { beforeAll, afterAll, expect, it } from "vitest";
const db = new PGlite();
beforeAll(async () => {
  await db.exec(`create role anon; create role authenticated; create role service_role;
    create table games(id text primary key, config jsonb, event_id text, opponent_id text, youtube_scheduled_broadcast_id text);
    create table score_events(game_id text references games);
    create table broadcast_sessions(game_id text references games);
    create table curlcoach_sessions(game_id text references games);
    create table game_completion_history(game_id text references games);
    create view game_completions as select * from game_completion_history;`);
  const sql = readFileSync(
    "supabase/migrations/0111_conditional_playoffs.sql",
    "utf8",
  );
  await db.exec(
    sql.slice(
      0,
      sql.indexOf("create or replace function public.read_public_team_games"),
    ) + "commit;",
  );
}, 30000);
afterAll(() => db.close());
it("prevents scoring, charting and streaming until the same slot is confirmed", async () => {
  await db.exec(
    `insert into games values ('slot','{"playoffRound":"Final","playoffConfirmed":false}', 'event', null, null);`,
  );
  for (const table of [
    "score_events",
    "broadcast_sessions",
    "curlcoach_sessions",
    "game_completions",
  ])
    await expect(
      db.exec(`insert into ${table} values ('slot')`),
    ).rejects.toThrow("Confirm playoff qualification");
  await db.exec(
    `update games set config=jsonb_set(config,'{playoffConfirmed}','true') where id='slot';`,
  );
  for (const table of [
    "score_events",
    "broadcast_sessions",
    "curlcoach_sessions",
    "game_completions",
  ])
    await db.exec(`insert into ${table} values ('slot')`);
  await expect(
    db.exec(
      `update games set config=jsonb_set(config,'{playoffConfirmed}','false') where id='slot'`,
    ),
  ).rejects.toThrow("history");
});
it("rejects a conditional slot with an assigned opponent, stream or no event", async () => {
  for (const tail of ["'event','opponent'", "null,null"])
    await expect(
      db.exec(
        `insert into games(id,config,event_id,opponent_id) values ('invalid','{"playoffRound":"Final"}',${tail})`,
      ),
    ).rejects.toThrow();
  await expect(
    db.exec(
      `insert into games(id,config,event_id) values ('stream','{"playoffRound":"Final","youtubeEnabled":true}','event')`,
    ),
  ).rejects.toThrow();
});
