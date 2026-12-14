import { openEntryTab, openGameAction } from "./entry-tabs";
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import {
  append,
  emptyState,
  setLineup,
  type State,
} from "../../src/lib/curlcoach/model";
import type { CoachGame, Workspace } from "../../src/lib/curlcoach/event";

// Shared tabbed entry regression coverage; phone and desktop layout is exercised in mobile-entry.spec.ts.
test.use({ viewport: { width: 820, height: 1180 } });

test.skip(!process.env.CURLCOACH_E2E, "Use the Shot Tracker config");
test.use({ screenshot: "only-on-failure", actionTimeout: 10000 });
const organizationId = "resume-fixture-organization";
const eventOne = "11111111-1111-4111-8111-111111111111";
const eventTwo = "22222222-2222-4222-8222-222222222222";
const gameOne = "33333333-3333-4333-8333-333333333333";
const gameTwo = "44444444-4444-4444-8444-444444444444";
const gameThree = "55555555-5555-4555-8555-555555555555";
const players = [
  { id: "alice", name: "Alice" },
  { id: "bob", name: "Bob" },
  { id: "chris", name: "Chris" },
];
const assignment = [
  "alice",
  "alice",
  "alice",
  "bob",
  "bob",
  "bob",
  "chris",
  "chris",
];
let javascript = "";
let stylesheet = "";

// Mount the real workspace with an authenticated actor scope. The lab server
// intentionally lacks that scope, so these visibly labelled browser fixtures
// exercise private reload behavior without weakening production access checks.
test.beforeAll(async () => {
  execFileSync(process.execPath, [
    "node_modules/tailwindcss/lib/cli.js",
    "-i",
    "src/app/globals.css",
    "-o",
    "work/resume-fixture.css",
    "--minify",
  ]);
  stylesheet =
    readFileSync("work/resume-fixture.css", "utf8") +
    readFileSync("src/app/curlcoach/coach.css", "utf8");
  const bundle = await build({
    bundle: true,
    format: "iife",
    jsx: "automatic",
    platform: "browser",
    write: false,
    tsconfig: "tsconfig.json",
    loader: { ".css": "empty" },
    plugins: [
      {
        name: "flag-clip-fixture",
        setup(builder) {
          builder.onResolve(
            { filter: /^@\/lib\/curlcoach\/shot-flag-clip$/ },
            () => ({ path: "clip", namespace: "flag-clip-fixture" }),
          );
          builder.onLoad(
            { filter: /.*/, namespace: "flag-clip-fixture" },
            () => ({
              contents: `export class ClipAccessError extends Error {}
              export async function watchCoachPreview(game,signal,receive) {
                window.previewCount = (window.previewCount || 0) + 1;
                window.previewConnections = (window.previewConnections || 0) + 1;
                signal.addEventListener('abort',()=>window.previewConnections--,{once:true});
                if (window.fixturePictures) {
                  const canvas=document.createElement('canvas');
                  const jpeg=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg'));
                  const bytes=new Uint8Array(8+jpeg.size);
                  bytes.set(new Uint8Array(await jpeg.arrayBuffer()),8);
                  const now = Date.now();
                  window.fixtureReplayStart = now - (window.fixtureMinutes ? 70000 : 8000);
                  for (const offset of (window.fixtureMinutes ? Array.from({length:71},(_,i)=>(70-i)*1000) : [8000,6000,4000,2000,1000,200,100,0])) {
                    new DataView(bytes.buffer).setFloat64(0,now-offset);
                    if (!signal.aborted) await receive(bytes.buffer.slice(0));
                  }
                  if (!signal.aborted) {
                    const timer=setInterval(()=>{
                      if (!window.fixturePictures) return;
                      new DataView(bytes.buffer).setFloat64(0,Date.now());
                      receive(bytes.buffer.slice(0));
                    },150);
                    signal.addEventListener('abort',()=>clearInterval(timer),{once:true});
                  }
                }
                if (!signal.aborted) await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
              }
              export async function prepareCoachReplay() {
                if (!window.fixturePictures) throw Error('Unexpected rolling preview');
                const at=Date.now();
                if(window.holdReplay) await new Promise(resolve=>window.finishReplay=resolve);
                return {capturedAt:new Date(at).toISOString(),duration:(at-window.fixtureReplayStart)/1000,minimum:0,replayId:"replay-fixture"};
              }
              export async function captureShotFlagClip(gameId, signal) {
              const response = await fetch('/__tracker_flag_clip.mp4', { signal });
              if (!response.ok) throw new Error('Fixture video offline');
              return { video: await response.blob(), duration: 12, minimum: 0, capturedAt: '2026-11-10T15:00:00.000Z' };
            }
            export async function captureCoachReplay(gameId, signal) {
              return {...await captureShotFlagClip(gameId,signal),replayId:"replay-fixture"};
            }
            export async function sendCoachReplay(gameId,clipId,startMs,_signal,endMs) {
              await fetch("/__tracker_replay_play",{method:"POST",body:JSON.stringify({gameId,clipId,startMs,endMs})});
            }`,
            }),
          );
        },
      },
    ],
    stdin: {
      loader: "tsx",
      resolveDir: process.cwd(),
      contents: `
        import React from "react";
        import { createRoot } from "react-dom/client";
        import EventWorkspace from "./src/app/curlcoach/EventWorkspace";
        const actorId = new URLSearchParams(location.search).get("actor") || "coach-one";
        createRoot(document.getElementById("root")).render(
          <EventWorkspace mode="streamer" unlocked accountScope={{ actorId, organizationId: "${organizationId}" }} />
        );
      `,
    },
  });
  javascript = bundle.outputFiles[0].text;
});

async function fixture(
  page: Page,
  options: {
    loseFirstLineupResponse?: boolean;
    lineupRequests?: string[];
    enhancedFailure?: "preferences" | "game";
    scheduleAnotherGame?: boolean;
    missingLinkedGame?: boolean;
    omitGameTwoFromSeason?: boolean;
  } = {},
) {
  const games = new Map<string, CoachGame>();
  const lineupReplies = new Map<string, State>();
  for (const [id, eventId, label] of [
    [gameOne, eventOne, "Game one"],
    [gameTwo, eventOne, "Game two"],
    [gameThree, eventTwo, "Game three"],
  ]) {
    if (options.missingLinkedGame && id === gameOne) continue;
    const state: State = {
      ...emptyState(),
      organizationId,
      gameId: id,
      roster: players,
    };
    games.set(id, {
      id,
      eventId,
      label,
      opponent: "Fixture opponent",
      teamName: "Fixture team",
      scheduledEnds: 8,
      scheduledStart:
        options.scheduleAnotherGame && id === gameTwo
          ? "2099-01-01T00:00:00Z"
          : undefined,
      status: "active",
      side: "home",
      initialHammer: "home",
      ends: [],
      scoreboardAvailable: false,
      roster: players,
      state,
    });
  }
  await page.route("**/__tracker_bundle.js", (route) =>
    route.fulfill({ contentType: "application/javascript", body: javascript }),
  );
  await page.route("**/__tracker_fixture**", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${stylesheet}dialog{max-height:90vh;overflow:auto}dialog label{display:block}</style><p>BROWSER TEST FIXTURE · mocked authorized API</p><div id="root"></div><script src="/__tracker_bundle.js"></script>`,
    }),
  );
  await page.route("**/api/curlcoach/enhanced**", (route) => {
    const isGame = new URL(route.request().url()).searchParams.has("gameId");
    if (options.enhancedFailure === (isGame ? "game" : "preferences"))
      return route.fulfill({
        status: 503,
        json: { error: "Synthetic observations outage" },
      });
    return route.fulfill({
      json: {
        documents: [],
        scope: { organizationId, actorUserId: "coach-one" },
      },
    });
  });
  await page.route("**/api/account/navigation", (route) =>
    route.fulfill({ json: { platformAdmin: false } }),
  );
  await page.route("**/api/curlcoach/workspace**", async (route) => {
    const request = route.request();
    if (request.method() === "POST") {
      const body = request.postDataJSON();
      const game = games.get(body.gameId)!;
      if (body.action === "set-lineup") {
        options.lineupRequests?.push(body.requestId);
        const previous = lineupReplies.get(body.requestId);
        if (previous) {
          await route.fulfill({ json: previous });
          return;
        }
      }
      if (
        (body.command?.expectedRevision ?? body.expectedRevision) !==
        game.state.revision
      ) {
        await route.fulfill({
          status: 409,
          json: { error: "Fixture revision conflict" },
        });
        return;
      }
      game.state =
        body.action === "set-lineup"
          ? setLineup(
              game.state,
              {
                action: "set-lineup",
                lineup: body.lineup,
                requestId: body.requestId,
                expectedRevision: body.expectedRevision,
              },
              "fixture-coach",
            )
          : body.action === "reopen" || body.action === "finish"
            ? {
                ...game.state,
                status: body.action === "reopen" ? "open" : "closed",
                reopened: body.action === "reopen",
                revision: game.state.revision! + 1,
              }
            : append(game.state, body.command, "fixture-coach");
      if (body.action === "set-lineup") {
        lineupReplies.set(body.requestId, game.state);
        if (options.loseFirstLineupResponse && lineupReplies.size === 1) {
          await route.abort("failed");
          return;
        }
      }
      await route.fulfill({ json: game.state });
      return;
    }
    const query = new URL(request.url()).searchParams;
    const eventId = query.get("eventId") || eventOne;
    const season = query.has("seasonId");
    const workspace: Workspace = {
      event: {
        id: season ? "season-fixture" : eventId,
        name: eventId === eventOne ? "Event one" : "Event two",
        source: "streamer",
        organizationId,
        seasonId: "season-fixture",
        games: [...games.values()].filter((game) =>
          season
            ? !options.omitGameTwoFromSeason || game.id !== gameTwo
            : game.eventId === eventId,
        ),
      },
      catalog: [
        { id: eventOne, name: "Event one", seasonId: "season-fixture" },
        { id: eventTwo, name: "Event two", seasonId: "season-fixture" },
      ],
      seasons: [{ id: "season-fixture", name: "Fixture season" }],
      refreshedAt: new Date().toISOString(),
    };
    await route.fulfill({ json: workspace });
  });
  await page.goto(
    `/__tracker_fixture?event=${eventOne}&game=${gameOne}#scoring`,
  );
  await expect(
    page.getByRole("combobox", {
      name: "Game",
      exact: true,
      includeHidden: true,
    }),
  ).toHaveValue(options.missingLinkedGame ? "" : gameOne);
  return games;
}

async function start(page: Page) {
  await page
    .getByRole("button", { name: "Start Charting", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Confirm lineup & start", exact: true })
    .click();
  await openEntryTab(page, "Execution");
  await expect(page.getByLabel("Numeric grade")).toBeVisible();
}
test("a game deep link takes precedence over another scheduled game", async ({
  page,
}) => {
  await fixture(page, { scheduleAnotherGame: true });
  await expect(
    page.getByRole("button", { name: "Start Charting" }),
  ).toBeVisible();
});

test("an unavailable deep link waits for the coach to choose another game", async ({
  page,
}) => {
  await fixture(page, { missingLinkedGame: true, scheduleAnotherGame: true });
  await expect(
    page.getByRole("heading", { name: "Linked game unavailable" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Start Charting" }),
  ).toBeHidden();
  await page.getByRole("button", { name: "Refresh event" }).click();
  await expect(
    page.getByRole("button", { name: "Refresh event" }),
  ).toBeEnabled();
  await expect(
    page.getByRole("heading", { name: "Linked game unavailable" }),
  ).toBeVisible();
  await openGameAction(page, "Change game");
  await page
    .getByRole("combobox", { name: "Game", exact: true })
    .selectOption(gameTwo);
  await expect(
    page.getByRole("button", { name: "Start Charting" }),
  ).toBeVisible();
});

test("refresh removes a deleted selected game and its cached charting controls", async ({
  page,
}) => {
  const games = await fixture(page);
  await start(page);
  games.delete(gameOne);
  games.delete(gameTwo);
  await page.getByRole("button", { name: "Refresh event" }).click();
  await expect(
    page.getByRole("button", { name: "Refresh event" }),
  ).toBeEnabled();
  await expect(
    page.getByRole("button", { name: "Next Turn", exact: true }),
  ).toBeHidden();
  await expect(
    page.getByRole("region", { name: "Current shot context" }),
  ).toBeHidden();
  await expect(
    page.getByRole("heading", {
      name: "Event data is unavailable",
      exact: true,
    }),
  ).toBeHidden();
});
for (const enhancedFailure of ["preferences", "game"] as const) {
  test(`Standard charting saves during a ${enhancedFailure} observations outage`, async ({
    page,
  }) => {
    const games = await fixture(page, { enhancedFailure });
    await start(page);
    await expect(page.getByRole("alert")).toContainText(
      "Synthetic observations outage",
    );
    await openEntryTab(page, "Execution");
    await page.getByLabel("Numeric grade").selectOption("4");
    const save = page.waitForRequest(
      (request) =>
        request.method() === "POST" &&
        request.url().includes("/api/curlcoach/workspace"),
    );
    await page.getByRole("button", { name: "Next Turn", exact: true }).click();
    expect((await save).postDataJSON()).not.toHaveProperty("enhanced");
    await expect(
      page.locator(".coach-scoring [role=status]").first(),
    ).toContainText("Saved.");
    expect(games.get(gameOne)!.state.events.at(-1)?.shot?.grade).toBe(4);
  });
}

test("new games require lineup confirmation and keep actions inside the selected game", async ({
  page,
}, info) => {
  await fixture(page);
  await expect(page.getByLabel("Numeric grade")).toBeHidden();
  await expect(page.locator(".coach-topbar").getByRole("button")).toHaveCount(
    1,
  );
  await page.getByRole("button", { name: "Start Charting" }).click();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page.getByLabel("Numeric grade")).toBeHidden();
  await start(page);
  await page.getByRole("button", { name: "Game info", exact: true }).click();
  await expect(
    page
      .getByRole("group", { name: "Game actions" })
      .getByRole("button", { name: "Edit lineup" }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Close Game info", exact: true })
    .click();
  await page.getByRole("button", { name: "Change", exact: true }).click();
  await page.getByLabel("End", { exact: true }).fill("3");
  await page
    .getByRole("dialog", { name: "Change", exact: true })
    .getByRole("button", { name: "Done", exact: true })
    .click();
  await openGameAction(page, "Change game");
  await page
    .getByRole("combobox", { name: "Game", exact: true })
    .selectOption(gameTwo);
  await expect(
    page.getByRole("button", { name: "Start Charting" }),
  ).toBeVisible();
  await expect(page.getByLabel("Numeric grade")).toBeHidden();
  await start(page);
  await openGameAction(page, "Change game");
  await page
    .getByRole("combobox", { name: "Game", exact: true })
    .selectOption(gameOne);
  await expect(page.getByLabel("End", { exact: true })).toHaveValue("3");
  await page.screenshot({
    path: "work/charting-flow-" + info.project.name + ".png",
    fullPage: true,
  });
});
test("completed games show only their closed panel until explicitly reopened", async ({
  page,
}) => {
  const games = await fixture(page);
  await start(page);
  games.get(gameOne)!.status = "completed";
  await page.getByRole("button", { name: "Refresh event" }).click();
  await expect(
    page.getByRole("heading", { name: "Game closed", exact: true }),
  ).toBeVisible();
  await expect(page.getByLabel("Numeric grade")).toBeHidden();
  await expect(page.getByRole("button", { name: "Edit lineup" })).toBeHidden();
  await page.getByRole("button", { name: "Reopen", exact: true }).click();
  await openEntryTab(page, "Execution");
  await expect(page.getByLabel("Numeric grade")).toBeVisible();
  expect(games.get(gameOne)!.status).toBe("completed");
  await page.reload();
  await openEntryTab(page, "Execution");
  await expect(page.getByLabel("Numeric grade")).toBeVisible();
  await openGameAction(page, "Finish private coaching session");
  await expect(
    page.getByRole("heading", { name: "Game closed", exact: true }),
  ).toBeVisible();
});
test("Flagged Shots opens on the just-finished game and shows its saved flag", async ({
  page,
}) => {
  const games = await fixture(page, { omitGameTwoFromSeason: true });
  for (const [gameId, note] of [
    [gameOne, "Flag from game one"],
    [gameTwo, "Flag from game two"],
  ]) {
    games.get(gameId)!.standaloneReviews = [
      {
        id: crypto.randomUUID(),
        audience: "player",
        playerId: "alice",
        playerName: "Alice",
        note,
        selectedAt: "2026-11-10T15:00:00Z",
      },
    ];
  }
  await page.getByRole("button", { name: "Refresh event" }).click();
  await openGameAction(page, "Change game");
  await page
    .getByRole("combobox", { name: "Game", exact: true })
    .selectOption(gameTwo);
  await start(page);
  await openGameAction(page, "Finish private coaching session");
  await expect(
    page.getByRole("heading", { name: "Game closed", exact: true }),
  ).toBeVisible();

  const seasonRequest = page.waitForResponse((response) =>
    new URL(response.url()).searchParams.has("seasonId"),
  );
  await page
    .getByRole("link", { name: "Analysis", exact: true })
    .first()
    .click();
  const flagged = page.getByRole("tab", { name: "Flagged shots", exact: true });
  await flagged.click();
  expect((await seasonRequest).ok()).toBe(true);
  const gameFilter = page.getByRole("combobox", { name: "Game", exact: true });
  const eventFilter = page.getByRole("combobox", {
    name: "Event",
    exact: true,
  });
  const flags = page.getByRole("region", { name: "Flagged shots" });
  await expect(gameFilter).toHaveValue(gameTwo);
  await expect(eventFilter).toHaveValue(eventOne);
  await expect(
    page.getByRole("combobox", { name: "Season", exact: true }),
  ).toHaveValue("season-fixture");
  await expect(flags.getByText("Flag from game two")).toBeVisible();
  await expect(flags.getByText("Flag from game one")).toHaveCount(0);
  await page.reload();
  await expect(gameFilter).toHaveValue(gameTwo);
  await expect(flags.getByText("Flag from game two")).toBeVisible();
  await gameFilter.selectOption(gameOne);
  await expect(flags.getByText("Flag from game one")).toBeVisible();
  await expect(flags.getByText("Flag from game two")).toHaveCount(0);
});

test("event transitions retain the event picker without flashing an unavailable error", async ({
  page,
}) => {
  await fixture(page);
  await openGameAction(page, "Change game");
  await page
    .getByRole("combobox", { name: "Event", exact: true })
    .selectOption(eventTwo);
  await expect(
    page.getByRole("button", { name: "Start Charting" }),
  ).toBeVisible();
  await openGameAction(page, "Change game");
  await expect(
    page.getByRole("combobox", { name: "Event", exact: true }),
  ).toHaveValue(eventTwo);
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Done", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Event data is unavailable" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Start Charting" }),
  ).toBeVisible();
  await expect(
    page.getByRole("combobox", {
      name: "Game",
      exact: true,
      includeHidden: true,
    }),
  ).toHaveValue(gameThree);
});
test("lost lineup response retries the original request and retains the three-player lineup", async ({
  page,
}) => {
  const requests: string[] = [];
  const games = await fixture(page, {
    loseFirstLineupResponse: true,
    lineupRequests: requests,
  });
  await page.getByRole("button", { name: "Start Charting" }).click();
  for (let i = 0; i < 8; i++)
    await page
      .getByRole("dialog")
      .getByRole("combobox", { name: "Rock " + (i + 1), exact: true })
      .selectOption(assignment[i]);
  await page.getByRole("button", { name: "Confirm lineup & start" }).click();
  await expect(page.getByRole("dialog").getByRole("alert")).toBeVisible();
  await page.getByRole("button", { name: "Confirm lineup & start" }).click();
  await openEntryTab(page, "Execution");
  await expect(page.getByLabel("Numeric grade")).toBeVisible();
  expect(requests).toHaveLength(2);
  expect(requests[0]).toBe(requests[1]);
  expect(games.get(gameOne)!.state.lineup).toEqual(assignment);
  expect(games.get(gameOne)!.state.lineupEvents).toHaveLength(1);
});
test("reload preserves drafts and lineup changes never rewrite recorded players", async ({
  page,
}) => {
  const games = await fixture(page);
  await start(page);
  await openEntryTab(page, "Shot");
  await page
    .getByRole("combobox", { name: "Shot type", exact: true })
    .selectOption("Draw");
  await openEntryTab(page, "Execution");
  await page.getByLabel("Numeric grade").selectOption("4");
  await page.getByRole("button", { name: /^Next Turn/ }).click();
  await expect(
    page.getByRole("combobox", {
      name: "Stone",
      exact: true,
      includeHidden: true,
    }),
  ).toHaveValue("2");
  await page.getByRole("tab", { name: "Shot Flags", exact: true }).click();
  await openEntryTab(page, "Shot Flags");
  await page.getByLabel("Private coaching note").fill("Next rock note");
  await page.reload();
  await openEntryTab(page, "Shot Flags");
  await expect(page.getByLabel("Private coaching note")).toHaveValue(
    "Next rock note",
  );
  await openGameAction(page, "Edit lineup");
  await page
    .getByRole("dialog")
    .getByRole("combobox", { name: "Rock 1", exact: true })
    .selectOption("chris");
  await page.getByRole("button", { name: "Save lineup", exact: true }).click();
  expect(games.get(gameOne)!.state.events[0].shot!.playerId).toBe("alice");
  await openGameAction(page, "Recorded shots");
  await page
    .getByRole("button", { name: "Remove attempt", exact: true })
    .click();
  await expect.poll(() => games.get(gameOne)!.state.events.length).toBe(2);
});

test("an inline reconnect restores the phone buffer and preserves the shot draft", async ({
  page,
}) => {
  await fixture(page);
  await start(page);
  await openEntryTab(page, "Shot Flags");
  await page.getByRole("switch", { name: "Flag shot for review" }).click();
  const note = page.getByLabel("Miss note (optional)");
  await note.fill("Keep this end and shot");
  const indicator = page.locator(".charting-video-dot:visible");
  await expect(indicator).toHaveAttribute("data-ready", "false");
  await page.evaluate(() => {
    Object.assign(window, { fixturePictures: true });
  });
  await page
    .getByRole("button", { name: "Reconnect video", exact: true })
    .click();
  await expect(indicator).toHaveAttribute("data-ready", "true");
  await expect(note).toHaveValue("Keep this end and shot");
  await expect(
    page.getByRole("switch", { name: "Flag shot for review" }),
  ).toBeChecked();
});

for (const source of ["buffered", "downloaded"] as const) {
  test(`Replay sends the selected ${source} range and leaves the current shot in place`, async ({
    page,
  }, testInfo) => {
    if (testInfo.project.name === "phone")
      await page.setViewportSize({ width: 390, height: 844 });
    if (source === "buffered")
      await page.addInitScript(() =>
        Object.assign(window, { fixturePictures: true }),
      );
    await page.route("**/__tracker_flag_clip.mp4", (route) =>
      route.fulfill({
        path: "public/celebrations/cat-dance.mp4",
        contentType: "video/mp4",
      }),
    );
    const requests: unknown[] = [];
    let confirm!: () => void;
    const receipt = new Promise<void>((resolve) => {
      confirm = resolve;
    });
    await page.route("**/__tracker_replay_play", async (route) => {
      requests.push(route.request().postDataJSON());
      await receipt;
      return route.fulfill({ body: "ok" });
    });
    const games = await fixture(page);
    await start(page);
    if (source === "buffered")
      await expect(page.locator(".charting-video-dot:visible")).toHaveAttribute(
        "data-ready",
        "true",
      );
    await openEntryTab(page, "Replay");
    const picker = page.getByRole("dialog", { name: "Load video" });
    const submit = picker.getByRole("button", { name: "Send to stream" });
    await expect(submit).toBeEnabled();
    const startHandle = picker.getByRole("slider", { name: "Replay start" });
    await startHandle.fill("1");
    await startHandle.press("ArrowRight");
    const endHandle = picker.getByRole("slider", { name: "Replay end" });
    const box = await endHandle.boundingBox();
    if (!box) throw new Error("Replay end handle is missing");
    const originalEnd = Number(await endHandle.inputValue());
    const trackWidth = box.width - 64;
    const right = box.x + box.width - 32;
    const y = box.y + box.height / 2;
    await page.mouse.move(right, y);
    await page.mouse.down();
    await page.mouse.move(right - trackWidth / 4, y, { steps: 4 });
    await page.mouse.up();
    await expect
      .poll(async () => Number(await endHandle.inputValue()))
      .toBeLessThan(originalEnd);
    await expect(
      picker.getByRole("slider", { name: "Replay start" }),
    ).toHaveValue("1.25");
    await endHandle.fill("2");
    expect(requests).toEqual([]);
    await submit.click();
    try {
      await openEntryTab(page, "Shot");
    } finally {
      confirm();
    }
    await openEntryTab(page, "Replay");
    await picker.getByRole("button", { name: "Close Load video" }).click();
    await expect(page.getByText("Replay sent to stream.")).toBeVisible();
    expect(requests).toEqual([
      { gameId: gameOne, clipId: "replay-fixture", startMs: 1250, endMs: 2000 },
    ]);
    expect(games.get(gameOne)!.state.events).toHaveLength(0);
  });
}

test("video flag choice survives shot edits and resets after Next Turn", async ({
  page,
}) => {
  await page.route("**/__tracker_flag_clip.mp4", (route) =>
    route.fulfill({ status: 503, json: { error: "Fixture video offline" } }),
  );
  await fixture(page);
  await start(page);

  const flag = page.getByRole("switch", {
    name: "Flag shot for review",
    exact: true,
  });
  const audience = page.getByRole("switch", {
    name: "Team flag",
    exact: true,
  });
  await openEntryTab(page, "Shot Flags");
  await expect(flag).not.toBeChecked();
  await flag.click();
  await expect(audience).not.toBeChecked();

  await openEntryTab(page, "Shot");
  await page
    .getByRole("combobox", { name: "Shot type", exact: true })
    .selectOption("Draw");
  await openEntryTab(page, "Execution");
  await page.getByLabel("Numeric grade").selectOption("4");
  await openEntryTab(page, "Shot Flags");
  await expect(flag).toBeChecked();
  await expect(audience).not.toBeChecked();

  await page.getByRole("button", { name: "Next Turn", exact: true }).click();
  await expect(
    page.getByRole("region", { name: "Current shot context" }),
  ).toContainText("Rock 2");
  await openEntryTab(page, "Shot Flags");
  await expect(flag).not.toBeChecked();
  await expect(audience).toHaveCount(0);
});

for (const firstAction of ["Next Turn", "Save Flag"] as const) {
  test(`Next Turn keeps the flag from ${firstAction} and retries the same flag after a lost reply`, async ({
    page,
  }) => {
    const warm = firstAction === "Next Turn";
    let downloads = 0;
    await page.addInitScript(
      (enabled) => Object.assign(window, { fixturePictures: enabled }),
      warm,
    );
    await page.route("**/__tracker_flag_clip.mp4", (route) => {
      downloads++;
      return route.fulfill({
        path: "public/celebrations/cat-dance.mp4",
        contentType: "video/mp4",
      });
    });
    const requests: string[] = [];
    const committed = new Map<
      string,
      NonNullable<CoachGame["standaloneReviews"]>[number]
    >();
    let games: Awaited<ReturnType<typeof fixture>>;
    let finishFirst!: () => void;
    const firstReply = new Promise<void>((resolve) => {
      finishFirst = resolve;
    });
    await page.route("**/api/curlcoach/local-review", async (route) => {
      const body = route.request().postData()!;
      const { review, chartedShotId } = JSON.parse(body);
      requests.push(body);
      committed.set(review.id, {
        id: review.id,
        audience: "team",
        playerId: null,
        playerName: null,
        note: review.notes,
        selectedAt: review.selectedAt,
        shotContext: review.shotContext,
        linkedShotId: chartedShotId,
      });
      games.get(gameOne)!.standaloneReviews = [...committed.values()];
      if (requests.length === 1) {
        await firstReply;
        await route.fulfill({
          status: 503,
          json: { error: "Fixture reply lost" },
        });
      } else {
        await route.fulfill({ json: { saved: true } });
      }
    });

    games = await fixture(page);
    await start(page);
    const indicator = page
      .getByRole("navigation", { name: "Shot Tracker shortcuts" })
      .getByRole("link", { name: "Charting", exact: true })
      .locator(".charting-video-dot");
    await expect(indicator).toHaveAttribute("data-ready", String(warm));
    if (warm) {
      // Simulate the iPhone interrupting a warm preview while picking a flag audience.
      await page.evaluate(() => {
        Object.assign(window, { fixturePictures: false });
        window.dispatchEvent(new Event("online"));
      });
      await expect(indicator).toHaveAttribute("data-ready", "false", {
        timeout: 6500,
      });
    }
    await page.getByRole("button", { name: "Change", exact: true }).click();
    const change = page.getByRole("dialog", { name: "Change", exact: true });
    await change.getByLabel("Throwing position").selectOption("Third");
    await change.getByLabel("End", { exact: true }).fill("4");
    await change.getByRole("button", { name: "Done", exact: true }).click();
    await openEntryTab(page, "Execution");
    await page.getByLabel("Numeric grade").selectOption("4");
    await openEntryTab(page, "Shot Flags");
    await page
      .getByRole("switch", { name: "Flag shot for review", exact: true })
      .click();
    await page.getByRole("switch", { name: "Team flag" }).click();
    await page
      .getByRole("button", { name: "Select Flag Start", exact: true })
      .click();
    if (warm) {
      await expect(
        page.getByRole("img", { name: "Selected Studio frame" }),
      ).toBeVisible({ timeout: 1500 });
    }
    await page
      .getByRole("button", { name: "Choose Start Point", exact: true })
      .click();
    const note = page.getByLabel("Miss note (optional)");
    expect(downloads).toBe(warm ? 0 : 1);
    await note.fill("Review the weight call");
    const nextTurn = page.getByRole("button", {
      name: "Next Turn",
      exact: true,
    });
    const shotContext = page.getByRole("region", {
      name: "Current shot context",
    });
    expect(requests).toHaveLength(0);
    try {
      if (firstAction === "Save Flag") {
        await page
          .getByRole("button", { name: "Save Flag", exact: true })
          .click();
        await expect.poll(() => requests.length).toBe(1);
      }
      await nextTurn.click();
      await expect.poll(() => requests.length).toBe(1);
      expect(games.get(gameOne)!.state.events).toHaveLength(0);
      await expect(shotContext).toContainText("Rock 1");
    } finally {
      finishFirst();
    }
    await expect(nextTurn).toBeEnabled();
    await expect(note).toHaveValue("Review the weight call");
    await expect(shotContext).toContainText("Rock 1");
    expect(games.get(gameOne)!.state.events).toHaveLength(0);

    await nextTurn.click();
    await expect(shotContext).toContainText("Rock 2");
    expect(requests).toEqual([requests[0], requests[0]]);
    expect([...committed.values()]).toMatchObject([
      { note: "Review the weight call", shotContext: { end: 4, shot: 5 } },
    ]);
    expect(games.get(gameOne)!.state.events).toHaveLength(1);
    expect([...committed.values()][0].linkedShotId).toBe(
      games.get(gameOne)!.state.events[0].shotId,
    );
    await page
      .getByRole("navigation", { name: "Shot Tracker shortcuts" })
      .getByRole("link", { name: "Analysis", exact: true })
      .click();
    await page.getByRole("tab", { name: "Flagged shots", exact: true }).click();
    const flag = page
      .getByRole("region", { name: "Flagged shots", exact: true })
      .getByRole("article")
      .filter({ hasText: "Review the weight call" });
    await expect(flag).toHaveCount(1);
    await expect(flag).toContainText(
      "Game one · vs Fixture opponent · End 4 · Shot 5",
    );
  });
}

test("Change recalls a recorded shot, saves an audited correction and returns to the current draft", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const games = await fixture(page);
  await start(page);
  await page.getByLabel("Numeric grade").selectOption("2");
  await page.getByRole("button", { name: "Next Turn", exact: true }).click();
  await expect(
    page.getByRole("region", { name: "Current shot context" }),
  ).toContainText("Rock 2");
  await openEntryTab(page, "Execution");
  await page.getByLabel("Numeric grade").selectOption("4");
  await page.getByRole("button", { name: "Change", exact: true }).click();
  await page.getByLabel("Stone", { exact: true }).selectOption("1");
  await page
    .getByRole("dialog", { name: "Change", exact: true })
    .getByRole("button", { name: "Done", exact: true })
    .click();
  await openEntryTab(page, "Execution");
  await expect(page.getByLabel("Numeric grade")).toHaveValue("2");
  await page.getByLabel("Numeric grade").selectOption("5");
  await page
    .getByRole("button", { name: "Save correction", exact: true })
    .click();
  await expect(
    page.getByRole("region", { name: "Current shot context" }),
  ).toContainText("Rock 2");
  await openEntryTab(page, "Execution");
  await expect(page.getByLabel("Numeric grade")).toHaveValue("4");
  const events = games.get(gameOne)!.state.events;
  expect(events).toHaveLength(2);
  expect(events[0].shotId).toBe(events[1].shotId);
  expect(events[0].shot?.grade).toBe(2);
  expect(events[1].shot?.grade).toBe(5);
});

test("a warm replay opens extended before Studio finishes and closely spaced handles stay independently draggable", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() =>
    Object.assign(window, {
      fixturePictures: true,
      fixtureMinutes: true,
      holdReplay: true,
    }),
  );
  await fixture(page);
  await start(page);
  await expect(page.locator(".charting-video-dot:visible")).toHaveAttribute(
    "data-ready",
    "true",
  );
  await page.waitForFunction(
    () =>
      Reflect.get(window, "fixtureReplayStart") &&
      Date.now() - Reflect.get(window, "fixtureReplayStart") > 70300,
  );
  await openEntryTab(page, "Replay");
  const picker = page.getByRole("dialog", { name: "Load video" });
  const begin = picker.getByRole("slider", { name: "Replay start" });
  const end = picker.getByRole("slider", { name: "Replay end" });
  const send = picker.getByRole("button", { name: "Send to stream" });
  await expect(begin).toBeVisible();
  await expect(send).toBeDisabled();
  await expect(
    picker.getByRole("button", { name: "Fine", exact: true }),
  ).toBeEnabled();
  await expect(picker.getByRole("button")).toHaveCount(4);
  expect(
    Number(await end.inputValue()) - Number(await begin.inputValue()),
  ).toBeCloseTo(60, 1);
  await begin.fill("54");
  await end.fill("54.5");
  await page.evaluate(() => Reflect.get(window, "finishReplay")());
  await expect(send).toBeEnabled();
  await expect(begin).toHaveValue("54");
  await expect(end).toHaveValue("54.5");
  await page.screenshot({ path: test.info().outputPath("replay-trim.png") });
  const bubble = picker.locator(".scrub-bubble");
  const green = await bubble.first().boundingBox(),
    red = await bubble.last().boundingBox();
  expect(green!.height).toBeGreaterThanOrEqual(44);
  expect(red!.y).toBeGreaterThanOrEqual(green!.y + green!.height);
  await page.mouse.move(green!.x + 32, green!.y + 22);
  await page.mouse.down();
  await expect(picker.locator(".scrub-lane").first()).toHaveAttribute(
    "data-held",
    "true",
  );
  await page.mouse.move(green!.x, green!.y + 22);
  await page.mouse.up();
  await expect(picker.locator(".scrub-lane").first()).toHaveAttribute(
    "data-held",
    "false",
  );
  expect(Number(await begin.inputValue())).toBeLessThan(54);
  await expect(end).toHaveValue("54.5");
});
test("silent preview renewal hands off before expiry and survives a second renewal", async ({
  page,
}) => {
  await page.clock.install();
  await page.addInitScript(() =>
    Object.assign(window, { fixturePictures: true }),
  );
  await fixture(page);
  await start(page);
  const dot = page.locator(".charting-video-dot:visible");
  await expect(dot).toHaveAttribute("data-ready", "true");
  for (const count of [2, 3]) {
    await page.clock.fastForward(96000);
    await expect
      .poll(() =>
        page.evaluate(() => [
          Reflect.get(window, "previewCount"),
          Reflect.get(window, "previewConnections"),
        ]),
      )
      .toEqual([count, 1]);
    await expect(dot).toHaveAttribute("data-ready", "true");
  }
});

test("a recovering phone preview replaces a stalled flag download without a page reload", async ({
  page,
}) => {
  await page.addInitScript(() =>
    Object.assign(window, { fixturePictures: true }),
  );
  await page.route("**/__tracker_flag_clip.mp4", async (route) => {
    await new Promise<void>((resolve) => page.once("close", () => resolve()));
    await route.abort().catch(() => undefined);
  });
  await fixture(page);
  await start(page);
  const dot = page.locator(".charting-video-dot:visible");
  await expect(dot).toHaveAttribute("data-ready", "true");
  await page.evaluate(() => Object.assign(window, { fixturePictures: false }));
  await expect(dot).toHaveAttribute("data-ready", "false", { timeout: 6500 });
  await openEntryTab(page, "Shot Flags");
  await page.getByRole("switch", { name: "Flag shot for review" }).click();
  await page.getByRole("button", { name: "Select Flag Start" }).click();
  const picker = page.getByRole("dialog", { name: "Select Flag Start" });
  await expect(picker.getByText(/Buffered footage ended/)).toBeVisible();
  const waiting = page.waitForRequest("**/__tracker_flag_clip.mp4");
  await picker.getByRole("button", { name: "Refresh video" }).click();
  await waiting;
  await page.evaluate(() => Object.assign(window, { fixturePictures: true }));
  await expect(dot).toHaveAttribute("data-ready", "true");
  await expect(
    picker.getByRole("button", { name: "Choose Start Point" }),
  ).toBeEnabled();
  await expect(picker.getByText(/Buffered footage ended/)).toHaveCount(0);
  await expect(picker.getByRole("img")).toBeVisible();
});
