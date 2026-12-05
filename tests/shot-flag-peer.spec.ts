import { expect, test } from "@playwright/test";
import { build } from "esbuild";
import { createHash } from "node:crypto";

const gameId = "11111111-1111-4111-8111-111111111111";
const clipId = "22222222-2222-4222-8222-222222222222";

// Only signaling is mocked. The two browser pages exchange the clip through
// real RTCPeerConnections, with no TURN server or application media endpoint.
const signalingFixture = `
export const RoomEvent = { Disconnected: "disconnected", ParticipantDisconnected: "left", ParticipantConnected: "joined", ParticipantMetadataChanged: "metadata" };
export class RpcError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
export class Room {
  listeners = new Map();
  on(event, fn) { const listeners = this.listeners.get(event) ?? new Set(); listeners.add(fn); this.listeners.set(event, listeners); }
  off(event, fn) { this.listeners.get(event)?.delete(fn); }
  emit(event, participant) { this.listeners.get(event)?.forEach(fn => fn(participant)); }
  async connect(url, role) {
    this.role = role;
    const gameId = '${gameId}';
    const studioId = 'studio-' + gameId;
    const coachId = 'coach-fixture';
    this.identity = role === 'studio' ? studioId : role === 'replay' ? 'replay-fixture' : coachId;
    this.handlers = new Map();
    const meta = (role) => JSON.stringify({role, gameId, expiresAt: Date.now() + 120000,...(role==='replay' && {replayActor:gameId})});
    this.remoteParticipants = new Map([[studioId, {metadata:meta('studio')}], [coachId, {metadata:meta('coach')}],['replay-fixture',{metadata:meta('replay')}]]);
    this.bus = new BroadcastChannel('shot-flag-fixture');
    this.bus.onmessage = async ({data}) => {
      if (data.type === 'left') {
        this.emit('left', {identity:data.source});
        return;
      }
      if (data.target !== this.identity) return;
      if (data.type === 'request' && this.handlers.has(data.method)) {
        try {
          const interrupted = window.interruptFirstOffer;
          if (interrupted) {
            window.interruptFirstOffer = false;
            const participant = this.remoteParticipants.get(data.source);
            const metadata = participant.metadata;
            participant.metadata = '';
            setTimeout(() => {participant.metadata = metadata; this.emit('metadata', participant);}, 50);
          }
          const answer = await this.handlers.get(data.method)({callerIdentity:data.source, payload:data.payload});
          if (interrupted) {
            document.querySelector('output').textContent = 'Offer interrupted before channel opened';
            return;
          }
          this.bus.postMessage({type:'answer', target:data.source, id:data.id, answer});
        } catch (error) {
          this.bus.postMessage({type:'answer', target:data.source, id:data.id, error:error.message});
        }
      }
    };
    this.localParticipant = { performRpc: ({destinationIdentity,payload,method}) => new Promise((resolve,reject) => {
      const id = crypto.randomUUID();
      this.bus.addEventListener('message', ({data}) => {
        if (data.type === 'answer' && data.id === id) data.error ? reject(Error(data.error)) : resolve(data.answer);
      });
      this.bus.postMessage({type:'request', target:destinationIdentity, source:this.identity, id, payload,method});
    })};
  }
  registerRpcMethod(method,handler) {
    this.handlers.set(method,handler);
    document.querySelector('output').textContent = 'Studio ready';
  }
  once(event, callback) { this.onDisconnect = callback; }
  async disconnect() { this.bus?.postMessage({type:'left',source:this.identity}); this.bus?.close(); this.onDisconnect?.(); }
}
`;

for (const mode of ["flag", "replay", "rolling", "rejoin"] as const) {
  const replay = mode === "replay";
  test(
    mode === "rejoin"
      ? "phone reconnects immediately after abandoning a clip offer with delayed participant metadata"
      : mode === "rolling"
        ? "phone freezes playable rolling frames for flags and sends native replay without downloading it"
        : replay
          ? "coach sends the exact previewed replay to live Studio once"
          : "authorized Shot Flags receives bytes from Studio through a direct data channel",
    async ({ context, page }) => {
      const source = Buffer.alloc(512 * 1024);
      for (let i = 0; i < source.length; i++) source[i] = (i * 17) % 253;
      const checksum = createHash("sha256").update(source).digest("hex");
      const bundle = await build({
        bundle: true,
        write: false,
        platform: "browser",
        jsx: "automatic",
        define: { "process.env.NODE_ENV": '"production"' },
        format: "iife",
        tsconfig: "tsconfig.json",
        plugins: [
          {
            name: "clip-signaling-fixture",
            setup(plugin) {
              plugin.onResolve({ filter: /^livekit-client$/ }, () => ({
                path: "livekit-client",
                namespace: "clip-fixture",
              }));
              plugin.onLoad(
                { filter: /.*/, namespace: "clip-fixture" },
                () => ({
                  contents: signalingFixture,
                }),
              );
            },
          },
        ],
        stdin: {
          resolveDir: process.cwd(),
          loader: "tsx",
          contents: `
import React from 'react';
import {createRoot} from 'react-dom/client';
import {useCoachVideo} from './src/app/curlcoach/useCoachVideo';
import RecentVideoPicker from './src/app/curlcoach/RecentVideoPicker';
import {setProgramPicture} from './src/lib/curlcoach/rolling-preview';
import { captureShotFlagClip, captureCoachReplay, sendCoachReplay, serveShotFlagClips } from './src/lib/curlcoach/shot-flag-clip';
const gameId = '${gameId}';
const out = document.querySelector('output');
const signal = AbortSignal.timeout(25000);
if (location.pathname === '/flag-studio-fixture') {
  Object.defineProperty(navigator, 'userAgent', {value:navigator.userAgent+' StudioReplayRange/1'});
  window.interruptFirstOffer = ${mode === "rejoin"};
  if (${mode === "rolling"}) {
    const camera = new Image();
    const canvas=document.createElement('canvas');
    canvas.width=32; canvas.height=18;
    camera.src=canvas.toDataURL();
    camera.onload=()=>setInterval(()=>setProgramPicture(gameId,camera),100);
  }
  let snapshot={state:1,availableMs:15000,durationMs:0,clipId:null};
  const status=()=>window.dispatchEvent(new CustomEvent('studio-session-status',{detail:{
    gameId,title:'Fixture',active:true,busy:false,presentation:'live',streaming:'armed',outputActive:true,live:true,canHoldStream:true,replay:snapshot
  }}));
  window.chrome = { webview: { postMessage({type, nonce, gameId: requestedGame,action,clipId,startMs,endMs}) {
    if(type==='studio-session-observe') return status();
    if(type==='studio-replay' && requestedGame===gameId) {
      if(action==='capture') {snapshot={state:3,availableMs:15000,durationMs:15000,clipId:'${clipId}'};status();}
      if(action==='play') {out.textContent += ' play '+clipId+' '+startMs; if(endMs!==undefined) out.dataset.end=String(endMs);}
      window.dispatchEvent(new CustomEvent('studio-replay-result',{detail:{gameId,nonce,ok:true}}));
      return;
    }
    if (type !== 'studio-coach-capture' || requestedGame !== gameId) return;
    window.dispatchEvent(new CustomEvent('studio-coach-capture-result', {detail:{
      gameId, nonce, ok:true, clipId:'${clipId}', duration:15, minimum:0, capturedAt:'2026-11-11T12:00:00Z'
    }}));
  }}};
  serveShotFlagClips(gameId, signal).catch((error) => out.textContent = error.message);
} else if (${mode === "rolling"}) {
  function Chart() {
    const {state,buffer}=useCoachVideo(gameId);
    return <><span>{state}</span><RecentVideoPicker gameId={gameId} buffer={buffer} loadClip={captureShotFlagClip} title="Flag" doneLabel="Choose Start Point" onChoose={(_,time)=>out.textContent='Flag selected'}/>
    <RecentVideoPicker gameId={gameId} buffer={buffer} replay loadClip={captureCoachReplay} title="Replay" doneLabel="Send to stream" onChoose={async(clip,time,_,end)=>{await sendCoachReplay(gameId,clip.replayId,Math.round(time*1000),signal,Math.round(end*1000));out.textContent='Replay sent';}}/></>;
  }
  createRoot(document.querySelector('main')).render(<Chart/>);
} else {
  let current = null;
  document.querySelector('button').onclick = async () => {
    if (current) {current.abort(); return;}
    current = new AbortController();
    out.textContent = 'Capturing';
    try {
      const clip = await (${replay} ? captureCoachReplay : captureShotFlagClip)(gameId, AbortSignal.any([current.signal,signal]));
      const sha = new Uint8Array(await crypto.subtle.digest('SHA-256', await clip.video.arrayBuffer()));
      out.textContent = clip.duration + 's ' + [...sha].map((byte) => byte.toString(16).padStart(2, '0')).join('');
      if(clip.replayId) document.querySelector('button').onclick=async()=>{
        try {await sendCoachReplay(gameId,clip.replayId,4250,signal);out.textContent='Confirmed';}
        catch{out.textContent='Rejected';}
      };
    } catch (error) { out.textContent = current.signal.aborted ? 'Cancelled' : error.message; }
    finally { current = null; }
  };
}
`,
        },
      });
      let localReads = 0;
      const grants: unknown[] = [];
      await context.route("**/api/curlcoach/clip-relay", (route) => {
        const request = route.request().postDataJSON();
        grants.push(request);
        return route.fulfill({
          json: { url: "wss://signal.invalid", token: request.role },
        });
      });
      await context.route(
        new RegExp(`/__studio-(?:replay|coach-clip)/${gameId}/${clipId}$`),
        (route) => {
          localReads++;
          expect(new URL(route.request().frame().url()).pathname).toBe(
            "/flag-studio-fixture",
          );
          return route.fulfill({
            body: source,
            contentType: "video/mp4",
            headers: { "content-length": String(source.length) },
          });
        },
      );
      await context.route(/\/flag-(studio|coach)-fixture$/, (route) =>
        route.fulfill({
          contentType: "text/html",
          body: `<button>Select Flag Start</button><output></output><main></main><script>${bundle.outputFiles[0].text}</script>`,
        }),
      );
      const studio = await context.newPage();
      await studio.goto("/flag-studio-fixture");
      await expect(studio.locator("output")).toHaveText("Studio ready");
      await page.goto("/flag-coach-fixture");
      if (mode === "rolling") {
        await expect(page.getByText("Video ready")).toBeVisible({
          timeout: 15000,
        });
        await page.getByRole("button", { name: "Flag", exact: true }).click();
        const picker = page.getByRole("dialog", { name: "Flag" });
        const choose = picker.getByRole("button", {
          name: "Choose Start Point",
        });
        await expect(choose).toBeEnabled();
        const slider = picker.getByRole("slider");
        const firstWindow = await slider.getAttribute("max");
        await picker
          .getByRole("button", { name: "−0.25 s", exact: true })
          .click();
        await expect(choose).toBeEnabled();
        await expect(slider).toHaveAttribute("max", firstWindow!);
        await expect(async () => {
          await picker
            .getByRole("button", { name: "Refresh recent video" })
            .click();
          await expect(slider).not.toHaveAttribute("max", firstWindow!, {
            timeout: 600,
          });
        }).toPass();
        await choose.click();
        await expect(page.locator("output")).toHaveText("Flag selected");
        await page.getByRole("button", { name: "Replay", exact: true }).click();
        const send = page.getByRole("button", { name: "Send to stream" });
        await expect(send).toBeDisabled();
        await page
          .getByRole("button", { name: "Start · Set", exact: true })
          .click();
        await expect(send).toBeDisabled();
        await page
          .getByRole("button", { name: "End · Set", exact: true })
          .click();
        await expect(send).toBeEnabled();
        await expect(studio.locator("output")).toHaveText("Studio ready");
        await send.click();
        await expect(page.locator("output")).toHaveText("Replay sent");
        const endMs = Number(
          await studio.locator("output").getAttribute("data-end"),
        );
        const startMs = Number(
          (await studio.locator("output").innerText()).split(" ").at(-1),
        );
        expect(endMs).toBeGreaterThan(startMs);
        expect(endMs).toBeLessThanOrEqual(15000);
        expect(localReads).toBe(0);
        expect(grants).toEqual(
          ["studio", "coach", "replay", "replay"].map((role) => ({
            gameId,
            role,
          })),
        );
        return;
      }
      await page.getByRole("button", { name: "Select Flag Start" }).click();
      if (mode === "rejoin") {
        await expect(studio.locator("output")).toHaveText(
          "Offer interrupted before channel opened",
        );
        await page.getByRole("button").click();
        await expect(page.locator("output")).toHaveText("Cancelled");
        await page.getByRole("button").click();
      }
      await expect(page.locator("output")).toHaveText(`15s ${checksum}`, {
        timeout: 20_000,
      });
      expect(localReads).toBe(1);
      if (replay) {
        await expect(studio.locator("output")).toHaveText("Studio ready");
        await page.getByRole("button").click();
        await expect(page.locator("output")).toHaveText("Confirmed");
        await page.getByRole("button").click();
        await expect(page.locator("output")).toHaveText("Rejected");
        await expect(studio.locator("output")).toHaveText(
          `Studio ready play ${clipId} 4250`,
        );
      }
      expect(grants).toEqual([
        { gameId, role: "studio" },
        ...(mode === "rejoin" ? [{ gameId, role: "coach" }] : []),
        ...(replay
          ? Array(3).fill({ gameId, role: "replay" })
          : [{ gameId, role: "coach" }]),
      ]);
    },
  );
}
