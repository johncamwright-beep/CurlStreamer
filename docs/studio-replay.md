# Studio replay

Replay opens a private, muted preview of a fixed snapshot of the recent program.
The operator scrubs to a start point or selects 15, 30, 45 or 60 seconds, then
chooses Play Replay. Preparing or cancelling a preview does not interrupt live
output. Presets are disabled until that much footage exists.

The program retains its recorded camera layout, scoreboard and sponsors. A
full-screen OBS Swipe wash and quiet synthetic whoosh introduce playback; a red
REPLAY bar remains across the top throughout playback. A LIVE wash returns to current live output.
The chooser closes when playback begins so the operator watches Program Preview.
Recorded program audio accompanies the replay. On each transition, outgoing audio
fades down over 300 ms and incoming audio ramps up over 300 ms around the covered
picture switch. Original source gains are restored; microphone sync is unchanged.
Return Live interrupts a replay early. Pausing/ending the stream overrides replay.
Decoder error or playback deadline also returns live.

In ShotTracker charting, open **Replay**, tap **Load video**, scrub to the
first frame, and tap **Send to stream**. The phone uses the Shot Flags fine
scrubber, including quarter-second adjustments. The replay runs from the
selected point to the end of that snapshot. Load video again for newer footage.
Keep the live game open in Studio and use the same local network on the phone.
The signed-in coach needs ShotTracker and broadcast access for that game.

## Local implementation

- The pinned OBS replay buffer shares the existing program encoders. It retains
  up to 62 seconds (keyframe allowance), with a 64 MiB encoded buffer budget.
- Only the latest 60 seconds are selectable. A saved MP4 lives in the existing
  private, per-session cache and is removed during session cleanup.
- A native decoder plays the captured program. The original camera/browser
  source stays active and is muted only while replay audio is on air.
- The buffer stops during replay and starts fresh on return, preventing a replay
  from entering the next replay window. The UI shows the brief buffering period.
- The operator preview uses a game-scoped WebView resource handler. An
  authenticated loopback endpoint serves bounded byte ranges from one cached
  snapshot. For phone replay, the same fixed snapshot travels over the private
  Shot Flags peer connection. A game-scoped LiveKit command carries the clip ID
  and start time back to Studio. Studio checks the coach, clip and live state
  before forwarding the existing native play command.
- New native commands require the `program-replay-v1` package capability and
  explicit `RPV1` readiness. Older Studio builds do not expose the control.
- Optional replay initialization failure leaves normal live output available.

## Validation

`native/m4-studio-recorder/replay-validation.mjs` runs the actual pinned OBS
recorder against a local synthetic browser source. It checks capture, playback,
automatic/manual return, recording continuity, decoded picture order and audio
frequency order. A second replay verifies that the buffer contains only new live
footage. It does not start an external broadcast.

The browser tests cover preview failure, fixed snapshot offsets, presets and
explicit Play/Return Live messages on desktop and mobile. The small WebM fixture
is synthetic FFmpeg testsrc video, generated at 320×180, 2 fps, 62 seconds using
libvpx-vp9 at 40 kbit/s. No customer recording is used.
