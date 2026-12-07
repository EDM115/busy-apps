# Codex Companion for BUSY Bar
Codex activity, usage, and context for the BUSY Bar. The USB dashboard observes local Codex CLI and ChatGPT Desktop chats. An opt-in connection to a shared Codex App Server adds controls for chats it owns.

## Run the dashboard
Connect the Bar by USB, select **APPS**, and use Node.js 24 or newer. A signed-in `codex` on `PATH` supplies current account quota. The app also watches local rollout files under `CODEX_HOME` or `~/.codex` for chat activity, context samples, settings, and a fallback quota snapshot. ChatGPT Desktop can use the monitor while its local chats are writing to that same Codex home. [BUSY HTTP API](https://docs.busy.app/bar/dev/http-api), [Codex App Server](https://learn.chatgpt.com/docs/app-server)

```sh
cd codex-companion/host
npm ci
npm start
```

The dashboard defaults to `http://10.0.4.20`. Use `npm start -- --no-sound` to mute this run, `npm start -- --device http://OTHER_ADDRESS` for a different local endpoint, or `npm start -- --preview` to inspect current observations from the terminal. Stop with `Ctrl+C` to release the display. The app yields to an active BUSY or CUSTOM timer and clears its own overlay when it observes the selector leave APPS.

## Control a shared Codex chat

Start the shared server, then open a CLI chat on it. Run the companion from the repository root in another terminal. Use the same `CODEX_HOME` for both clients.

```sh
codex app-server daemon start
codex --remote unix://
```

```sh
npm --prefix codex-companion/host start -- --control unix://
```

`--control` also accepts `unix:///absolute/path.sock` or a numeric loopback WebSocket such as `ws://127.0.0.1:8765` for a locally hosted server. The companion checks that the selected chat is already loaded on that server. A new chat becomes selectable after its first turn starts writing a rollout. The installed ChatGPT Desktop build uses a private App Server connection and remains available in observer mode. [App Server transports](https://learn.chatgpt.com/docs/app-server), [Loaded-thread replay in Codex 0.174.0](https://github.com/openai/codex/blob/rust-v0.174.0/codex-rs/app-server/src/request_processors/thread_lifecycle.rs#L1340-L1378)

Connect the Bar by USB. If the companion has yet to see the mode selector, move it away from **APPS** and back. On Overview, **Start** opens requests for the selected chat. Turn the wheel to review each page of the action, then hold **Start** for about one second and release when the last page says **Hold START**. **Back** leaves the review. The hold is checked on the Bar and host clocks so a tap from the Bar’s HTTP input API cannot confirm a Codex action.

![Approval review on both displays with Hold START as the final action](screenshots/codex-control.png)

| Action | Available from the Bar |
| --- | --- |
| Shell and network approval | Allow once, deny, or cancel the turn where the server offers that decision. The review shows the command and directory, or the network destination |
| File-change or permission request | Deny, or grant a reviewable network-only permission for the current turn. Review diffs, filesystem grants, and persistent policy changes in Codex |
| Questions | Pick from the offered choices for every question, then review and send the answers together. Answer free-text and secret questions in Codex |
| Model, thinking level, and speed | On **Settings → Start**, choose from the selected model’s advertised options. Changes apply to later turns |
| Interrupt | On **Overview → Start → Stop turn**, review and confirm the current turn |

You can still answer in the original client. Once that request resolves, the companion drops the pending review. Changing chats or losing the connection also invalidates a staged confirmation. [App Server approvals and user input](https://learn.chatgpt.com/docs/app-server#approvals)

## Controls

| Physical control | Action |
| --- | --- |
| Rotate the wheel | Cycle through Overview → Usage → Context → Chats → Agents → Settings. In a menu, move among options. In a review, turn one step to read the next page |
| Press the wheel (**OK**) | Use the secondary shortcut to choose chats, quota windows, or agents, or select a highlighted menu option |
| Press **Back** | Close a review or menu, or cancel a chat or quota selection. In page navigation, return to Overview |
| Press **Start** | Open the page menu or pending requests, select the highlighted option, or confirm a chat or quota selection |
| Hold **Start** and release | Send a Codex action from its final review page |
| Move the mode selector | Select **APPS** to show the dashboard or another position to release the display to the Bar |

When choosing a quota window or chat, the front shows `>` beside the reset time or project name. Menu preferences are saved in `busy-bar-settings.json` under `CODEX_HOME` or `~/.codex`.

| Start menu | Options |
| --- | --- |
| Overview | Show activity, the model, or numeric usage under the status. Toggle the background. With shared control enabled, review requests or interrupt the current turn |
| Usage | Choose a quota window, switch the front between local time and time left, or refresh quota immediately |
| Context | Switch the front token counts between compact and exact |
| Chats | Choose a chat, jump to the next waiting chat, or sort by recent activity or project name |
| Agents | Browse the selected chat’s delegated agents |
| Settings | Toggle sounds, lights, text scrolling, or the background. Select **Play cue** to audition a sound and light combination. With shared control enabled, choose Codex settings for later turns |

![Settings Start menu with the Ended test cue selected above Play cue](screenshots/start-menu.png)

## Screen guide

These are captures from a BUSY Bar running firmware 1.5.1 with sample chats and quota values. Each pair shows the color front display on the left and the monochrome rear display on the right. The symbols at the far right of the rear display are the Bar’s system indicators. The Codex logo appears on every page. The optional animation loops during **Working** and **Tool** and holds on its still frame in other states, including **Ended**. Text that exceeds its allotted width scrolls on the Bar.

### Overview

![Ended with the still Codex logo, activity age, two vertical meters, and chat details on the rear](screenshots/overview-ended.png)

The front shows the status and the current tool, model and effort, or time since activity. Use **Start → Home detail** to show the model or numeric usage instead. Questions and approvals show **Open Codex**. The first vertical meter shows the first quota’s remaining allowance. The second shows the second quota’s remaining allowance, or context used when a second quota window is unavailable. Green, amber, and red indicate headroom. The rear shows the project, status and any observed step, model and reasoning effort, and time since activity.

![Tool status with the animated Codex logo, Reading files, particles, and two vertical quota meters](screenshots/overview-working.png)

These are the activity labels you can see on the front display.

![Nine front display states: Idle, Working, Tool, Question, Approval, Ended, Stopped, Error, and Stale](screenshots/states.png)

| Label | Meaning |
| --- | --- |
| Idle | No active turn has been observed |
| Working / Tool | A turn is in progress, or Codex is running an observed tool |
| Question / Approval | Codex is waiting for input. Answer or decide in Codex |
| Ended | Codex finished the turn. Check the chat for the result |
| Stopped / Error | A turn was interrupted or Codex reported an error |
| Stale | A previously active chat has had no observed activity for five minutes |

![Approval in red with Open Codex on the front and Respond in Codex on the rear](screenshots/approval.png)

### Motion and alerts

![Six front-screen captures showing Standard, Fast, Ultrafast, Question, Approval, and Ended in reading order](screenshots/motion.gif)

Working and Tool use horizontal particles. Standard is blue, Fast is faster and teal, and Ultrafast is fastest and violet. The dashboard uses the tier reported by Codex and falls back to Standard when the tier is unknown. Question uses amber rain, Approval uses red rain, and Ended has a still background. The original patterns take inspiration from the BUSY timer and the Claude plugin’s ambient animations. [BUSY animation format](https://docs.busy.app/bar/dev/firmware/file-formats), [Claude plugin display layout](https://github.com/nicoSWD/busybar-claude#display-layout), [Codex speed modes](https://learn.chatgpt.com/docs/agent-configuration/speed)

The selected chat’s transitions and newly observed questions or approvals in other chats can trigger sound and lights. Both are on by default and can be toggled separately in **Settings → Start**. The firmware controls the blink cadence and the Bar’s volume setting controls playback volume.

| Event | Light | Sound |
| --- | --- | --- |
| Question | Yellow | Two rising notes |
| Approval | Red | Two repeated notes and a higher prompt |
| Ended | Green | A three-note rising chime |
| Error | Pink | A three-note falling chime |
| Stopped | Orange | Two low, spaced notes |

### Usage

![Usage with 78 percent left in the 5 hour window and 43 percent left for the week, with both reset times on the rear](screenshots/usage.png)

The front shows the selected window’s label, remaining percentage and bar, and local reset time or time left. The rear shows up to two windows at a time, each with its remaining allowance and local reset time. A weekly-only plan shows one row. Press **OK** and rotate the wheel to select a window or reach extra model quotas when Codex reports them. The rear footer can also show when quota was last seen.

![Usage in selection mode showing an extra model quota at 24 percent remaining](screenshots/usage-extra.png)

### Context

![Context at 66 percent with 172,032 of 262,144 tokens used and the sample age on the rear](screenshots/context.png)

Both bars fill as the selected chat uses its context window. The front shows the percentage used and compact or exact token counts, and its bar changes color as the window fills. The rear shows exact counts and the time since the last sample. After compaction, the dashboard waits for a new sample.

### Chats

![Chats in selection mode with one running and one waiting chat shown on the rear](screenshots/chats.png)

0.1.0 sampled the 24 most recently written root chats and kept the selected chat by ID. The front and notification cues followed only that selection. The dashboard now counts running and waiting chats on the rear of Overview and Chats, keeps the selected chat as other chats become active, and offers **Start → Next waiting**. The rear lists four projects per screen. Recent activity in a delegated agent can move an older parent into the latest 24. Finishing a turn in another chat leaves the selection and its display unchanged.

### Agents

![Agents page with two active and four observed agents, including a nested researcher](screenshots/agents.png)

The front shows the active-to-observed count for the selected chat. Use **OK** and the wheel to browse agent names. The rear shows running, waiting, ended, stopped, error, or older observations and the current tool where reported. Nested agents appear as `parent/child`. Internal Guardian reviews stay out of the delegated agent count. Progress comes from observed lifecycle and tool events. [Codex 0.174.0 rollout event policy](https://github.com/openai/codex/blob/rust-v0.174.0/codex-rs/rollout/src/policy.rs#L135-L176)

### Settings

![Settings for the selected chat with model, reasoning effort, service tier, approval policy, reviewer, permissions, and mode](screenshots/settings.png)

The front shows the model and reasoning effort. The rear also shows the service tier, approval policy and reviewer, permissions, and collaboration mode as reported by Codex. On a shared chat, press **Start** to change the model, thinking level, or speed for later turns.

### Browser preview
Run `npm run stream` from `host/` and open [127.0.0.1:8787](http://127.0.0.1:8787) to see both screens. You can run it alongside `npm start`. The preview shows whatever the Bar is currently displaying, and closes its stream while the browser tab is hidden. Use `npm run stream -- --port 8791` for a different local port.

The preview draws at the browser’s frame cadence up to 60 fps. Firmware 1.5.1 pushes up to 10 front-screen updates per second over its status WebSocket. The preview captures the rear screen separately up to 20 times per second, with one request in flight. The logo still plays at 60 fps on the physical Bar. [Firmware screen streaming](https://github.com/busy-app/busybar-firmware/blob/2847aa03/applications/services/web_server/http_api/api_status_streaming.c)

### Optional animation and approval signals
Overview has a built-in still frame of the Codex logo. To prepare your GIF, install FFmpeg and uv, then run `npm run logo -- path/to/logo.gif` from `host/`. The command crops the shared transparent border, sizes the artwork to fit the full 16-pixel height, and uses the firmware 1.5.1 converter to make a 60 fps loop and a single-frame `idle` section in `assets/logo.anim`. You can also pass your own `.anim` up to 16×16 pixels with `npm start -- --logo path/to/logo.anim`. The built-in frame covers animation upload failures and files without an `idle` section. Keep local artwork in the ignored assets directory unless you have distribution rights. [BUSY animation format](https://docs.busy.app/bar/dev/firmware/file-formats)

For approval alerts in local Codex clients, run `npm run -s hooks` from `host/` and merge the printed entries into your existing `hooks.json` in `CODEX_HOME`. Preserve your other handlers. Review and trust the new handlers in Desktop **Settings → Hooks** or CLI `/hooks`. The optional observer records a temporary pending flag and turn ID. **Open Codex** on Overview means the companion is observing an action that can be handled in the owning client. [Codex hooks](https://learn.chatgpt.com/docs/hooks)

Run `npm test` and `npm run typecheck` from `host/` to verify local changes.

### Verified platforms
The physical Bar on firmware 1.5.1 rendered all six pages over USB. Initial hardware checks captured the physical wheel, OK, Back, and Start. The latest USB test exercised Start and Back in every menu and confirmed a saved setting. The selector yielded to the Bar’s Settings screen and restored the dashboard on returning to APPS. Native Windows USB hardware still needs checking.

Codex CLI 0.174.0 on macOS discovered and ran the approval observer in an isolated Codex home with a local model fixture. The installed ChatGPT Desktop also ran the trusted observer for a live shell approval request in the current chat. The physical Bar showed **Approval**, and the hook cleared after the request was denied in Desktop. An isolated real App Server with a local model fixture and simulated Bar input verified one-time shell approval, cancellation, file-change denial, a finite answer, and a model change. The same test kept the request pending through ordinary taps. The hardware menu tests and simulated hold tests were run independently.

On Windows 11 ARM64, a portable Node runtime passed the tests and typecheck. The smoke test ran the `.cmd` launch path against a Codex fixture, executed the generated hook command from a directory with spaces, parsed a Windows rollout path, and drew and cleared the weekly-only dashboard against a local HTTP device fixture.

## Remaining work

- **Desktop control.** The installed app owns its chats over private stdio. A supported shared endpoint or a relay that starts with the owning client is the next integration. A trusted `PermissionRequest` hook could give standalone Desktop a separate approval path. [Codex hooks](https://learn.chatgpt.com/docs/hooks)
- **Broader actions.** Message composition, queueing, steering, free-text replies, diff review, and persistent policy edits need their own interaction. The active root’s Agents page shows status and tool progress. Answering a child’s own prompt still needs that child’s owning client.
- **Distribution and hardware.** Test the shared workflow on native Windows hardware and test the deliberate Start hold with an operator on a physical Bar. An installable BUSY app and authenticated LAN controls remain separate work.

## Original feasibility notes
These research notes from 6 December 2026 cover the observer and possible future releases. The shared-chat setup and verification above describe the current implementation.

## Verdict
The companion is feasible on stock firmware 1.5.1. A TypeScript host process can monitor local Codex CLI and ChatGPT Desktop chats and turn the Bar into a controller for chats on a Codex App Server the companion can reach. Start with a USB host widget to validate the display and controls on this Mac, then add an installable BUSY JS app if you want to launch it from the APPS menu or distribute it through the catalog. Both can use the same host state and Codex adapters. [BUSY HTTP API](https://docs.busy.app/bar/dev/http-api), [BUSY JS apps](https://docs.busy.app/bar/dev/js-apps), [Codex App Server](https://learn.chatgpt.com/docs/app-server)

**The main open question is action coverage for ordinary Desktop chats.** Hooks cover observation and certain permission decisions. Exact answers, immediate interruption, steering, and settings updates need a connection to the server handling that chat, or a relay that is already on its protocol connection. The installed Desktop bundle contains `CODEX_APP_SERVER_WS_URL`, and a community setup used it to share a server with the CLI on macOS. Treat this as an opt-in experiment until tested with the current Desktop app on both platforms. Desktop’s documented SSH project workflow is another option for a project that already runs on a separate host. [Shared-server experiment](https://gist.github.com/ale-rinaldi/80f063b60177f1281e219ebd68587a4d), [Desktop remote connections](https://learn.chatgpt.com/docs/remote-connections), [Codex hooks](https://learn.chatgpt.com/docs/hooks)

## What works where

| Feature | Ordinary local CLI or Desktop chat | Chat on a connected App Server |
| --- | --- | --- |
| Five-hour and weekly usage left, reset times | Read the matching signed-in ChatGPT account through App Server. An available snapshot may also come from an observed rollout. | `account/rateLimits/read` and `account/rateLimits/updated`. Map windows by duration, handle additional buckets, and mark stale or absent values. |
| Which chat is active, working, using a tool, interrupted, or waiting | Trusted hooks cover lifecycle and supported tools. An optional rollout reader can add plan steps and progress with version-dependent coverage. A `Stop` hook means the turn ended. | Use thread status, turn, plan, and item events. List chats with stable IDs and keep selection across reordering. |
| Context window | Show the last observed or estimated value if the rollout contains suitable telemetry. Show its age and reset the estimate on compaction until fresh data arrives. | Use `thread/tokenUsage/updated` with reported `modelContextWindow` when available. Derive the gauge from the current context sample and verify against Codex around compaction. |
| Model, reasoning effort, tier, permission mode | Hooks expose fields such as model and permission mode. Label remaining metadata as observed or configured, and show unknown values as unknown. | Read effective settings and available choices from the server. Keep model, effort, service tier, approval policy, reviewer, sandbox or permission profile, and collaboration mode distinct. |
| Change model, effort, service tier, or mode | Ordinary clients expose these settings in their own UI. | `thread/settings/update` sets supported options for future turns. Experimental `turn/settings/update` exposes model, effort, service tier and reviewer for a running turn, with changes applying at supported boundaries. Permission profiles and approval policy belong to the future-turn path. |
| Send, queue, or steer a message | CLI 0.174.0 has `codex queue` for an existing chat. Verify the target server and delivery behavior before enabling it. An enqueued message can wait for the owner and can be distinct from an in-flight turn. | Use `turn/start`, `thread/queue/add`, or `turn/steer` according to whether the user wants a new turn, a queued message, or immediate steering. |
| Stop a running turn | Use the original client when it owns a separate server. Hooks can report the interruption. | `turn/interrupt` with the selected thread and expected active turn ID. |
| Approve or deny a permission request | A trusted, bounded `PermissionRequest` hook can respond to supported events before the normal prompt. Test coverage for Bash, file changes, network and MCP per client and account policy. | Respond to the specific server request and track resolution. Only offer decisions supported by that request and by the companion UI. |
| Show and answer a Codex multiple-choice question | Exact delivery from the Bar requires the chat’s live server or a relay on the protocol path. Hook and rollout observations are suitable for alerts only when they identify the event reliably. | Handle `item/tool/requestUserInput`, preserving question IDs and original option labels. Distinguish blocking from nonblocking requests, and invalidate them on `serverRequest/resolved`. Use the host UI for free text, secret fields, or detail that cannot fit. |

Use the existing Codex sign-in for ChatGPT quotas. Match the limits to the account and model bucket shown in Codex. Permissions such as “Approve for me,” manual approval, custom profiles and full access can combine different reviewer, approval policy, and sandbox settings. Expose the settings the connected server accepts and verify which requests still reach the user under each policy. Local hooks cover work that reaches that host. Cloud chats or chats running on another machine need their own integration point. [Codex App Server protocol](https://learn.chatgpt.com/docs/app-server), [Codex CLI 0.174.0](https://github.com/openai/codex/releases/tag/rust-v0.174.0), [queue implementation](https://github.com/openai/codex/blob/rust-v0.174.0/codex-rs/tui/src/session_queue_commands.rs), [Codex permission modes](https://learn.chatgpt.com/docs/permission-modes)

## What Droppy shows
Droppy uses two mechanisms. Its Agents documentation describes tracking Codex CLI turns from rollout logs, which explains how it can show current tools and files even without owning the chat. The installed `droppy-agent.py` is a separate stdio proxy launched in place of a protocol command. It launches `codex app-server`, forwards traffic between the original client and Codex, and mirrors supported questions and approvals to Droppy over a private Unix socket. It converts a selected option back into the original request's reply format, lets the first answer win, and clears prompts on resolution or cancellation. Secret questions stay in the original UI. The Mac has Droppy 16.3.0-beta.1 and its `AgentPrompts` socket. Which installed client launches this proxy was outside the local verification. [Droppy Agents](https://getdroppy.app/features/agents), [bundled helper](/Applications/Droppy.app/Contents/Resources/droppy-agent.py)

Use hooks for general observation and the documented Codex protocol for live control. For a client that accepts a configurable App Server launch command, Droppy’s relay is a concrete implementation reference. A direct App Server connection is simpler when both clients can use one server. Keep Droppy optional so macOS and Windows share the same TypeScript host implementation.

## What the catalog demonstrates

- **Codex Sessions** uses trusted, asynchronous hooks → loopback collector → authenticated LAN status API → native app. Its wheel selects a chat, Back exits, and changed elements update without restarting the scrolling project name. It reports approval signals and keeps actions in Codex. Its published validation reports a real Desktop hook test on 1.5.1 and identifies CLI and concurrent chat cases still to verify. [Catalog entry](https://apps.busy.app/apps/io.github.cassiodeveloper.codex), [published source](https://github.com/cassiodeveloper/codex-sessions-busybar/tree/e61f7bee093dba24ae29883e6c9dfdcc085f71af)
- **Claude Code Sessions** shows the next step on the same hardware. The Bar polls the host for state and can post an allow, deny, or dismiss decision tied to the pending prompt ID. The daemon holds the Claude hook open and dismissal hands the request back to Claude’s terminal. USB is used for installation and setup, with live traffic reaching the host over the LAN. Use this as a reference for pairing, timeout, and handback. [Catalog entry](https://apps.busy.app/apps/app.mrlunev.claude_code), [published source](https://github.com/mrlunev/busybar-claude-code/tree/6041947308b964e921d9e27f95cf4af5a33081ff)
- **Earlier community tools** still offer good references. `wowlocal/busy-codex` shows the animation and layout potential, `busybar-codex` explores deeper macOS client control through client-specific integrations, and `bsbctl` demonstrates request-bound approval interactions. Derive the portable implementation from the documented protocols. [wowlocal](https://github.com/wowlocal/busy-codex), [busybar-codex](https://github.com/kylewhirl/busybar-codex), [bsbctl](https://github.com/lxdb/bsbctl)

## Device and host requirements

1. **USB prototype.** Use the Bar’s `/api/display/draw`, asset and audio APIs, and local `/api/status/ws` stream. Subscribe and decode the binary stream to handle wheel direction, button press/release, and selector changes. The stream exposes no input provenance. Treat it as a control channel on a trusted local connection and test how injected events behave before enabling Bar approvals. Derive holds from press/release and clear the threshold state on reconnect. Keep Codex controls armed only when the companion is active in APPS. Use one display application name, a priority below an active BUSY/CUSTOM timer, selective cleanup, and a short stale-display timeout. [HTTP API](https://docs.busy.app/bar/dev/http-api), [1.5.1 event publisher](https://github.com/busy-app/busybar-firmware/blob/2847aa03/applications/services/state_publisher/subscriptions.c), [TypeScript SDK](https://github.com/busy-app/busylib-ts)
2. **Installable app.** Use the BUSY JS runtime for input and both screens. `listen("input", …)` provides short and long presses, with long Back reserved for force quit. Device-side `fetch` reaches the host over Wi-Fi. USB supports install and host-to-Bar HTTP, and a USB-only solution can use the host widget. Use a configured local host address, an app-scoped credential, and a small versioned state/response API. Separate loopback hook ingress from device-facing status and actions. Validate authenticated transport on real hardware before enabling sensitive actions over LAN. [Firmware 1.5.1 JS reference](https://github.com/busy-app/busybar-firmware/blob/2847aa03/documentation/JavaScript%20Applications.dox.md)
3. **Displays and assets.** Use the 72×16 front matrix for the Codex animation, state, and two independent usage or context bars. Use the 160×80, 16-shade rear display for the selected chat, quota reset times and exact action or choice details. Supply the original GIF, convert it to firmware `.anim` with a static fallback, and check the rights before distributing it. Add optional `.snd` clips for question, completion, acknowledgement, and error with mute and rate limits. Firmware 1.5.1 exposes a single `led_notification_color` blink per draw request, so use the status light for brief events and use the screen for persistent severity, with text or shape as a second cue. [BUSY technical specs](https://docs.busy.app/bar/tech-specs), [file formats](https://docs.busy.app/bar/dev/firmware/file-formats), [animation source format](https://github.com/busy-app/busybar-firmware/blob/2847aa03/assets/animations/README.md)
4. **Control layout.** Rotate the wheel to switch overview, quotas, context, chats, settings, and actions or to select an option. Click the wheel to open a screen or stage an action. Show the exact project, request, and choice on the rear screen. Use Start to confirm, with a deliberate hold for stop, approvals, and other consequential actions. Back cancels or returns and offers an explicit handoff to Codex for pending prompts. Use message presets such as “summarize the current status” for Bar-only sending, with an optional host text composer for arbitrary messages.
5. **Host setup.** Use the same Node 24/TypeScript code on macOS and native Windows, with Linux as a possible host. Install the matching hooks into the intended `CODEX_HOME`, preserve existing entries, and use Codex’s own trust review. Detect the installed CLI and protocol versions, and negotiate features from the connected server. Start with a foreground command, then package start, stop, and uninstall for macOS and Windows if distributing it. Test USB networking, Windows firewall and path handling, and separate WSL/SSH environments if supported. The installed Mac default is Node 26.13.0. Use the project's pinned Node 24 for BUSY builds, and verify the current `@busy-app/cli` before pinning it, especially its known 0.6.0 Windows font-map issue. [BUSY agent guide](https://raw.githubusercontent.com/busy-app/agents/main/start.md), [busy-tools](https://github.com/busy-app/busy-tools)
6. **Host state and pending actions.** Normalize hook, rollout, and App Server events by chat and turn, preserve the selected chat, handle late events, and carry the age and source of each value. Bind each confirmation to the selected chat, turn, item, request ID, connection, and expiry. Reject stale, duplicate, or changed requests, including when a second client answers or the Bar loses the connection. Permit one-time approvals with a reviewable summary, let unsupported or ambiguous requests fall back to Codex, and leave changes such as full access, remembered grants, or policy amendments in the host UI by default. Keep tokens, prompts, diffs, full paths, and secret answers off the front display and out of logs. For a bounded hook, timeout or disconnect should defer to Codex’s normal flow.

## Build and verification order

1. **First usable version.** Build a USB-only observer with the GIF-derived animation, chat selector, activity states, five-hour/weekly quotas, context, and model metadata. Validate one real local CLI chat and one Desktop chat, watch both concurrently, and confirm the screen clears or indicates stale data on exit, sleep, or disconnect.
2. **Controlled session.** Use a disposable shared App Server session. Verify actual CLI attachment, exact finite choices including multi-question and nonblocking cases, queue delivery, send, steer, interrupt, and next-turn settings. Verify a concurrent answer from the original client, request expiry, and reconnect. Separately test Desktop attachment with the installed build and then on Windows. The desktop setting observed in the bundle remains experimental.
3. **Permission decisions and native package.** Verify which real requests reach trusted hooks and which arrive as App Server requests, then exercise allow-once, deny, handback, and policy rejections with harmless fixtures. Test injected input and stale actions before enabling permission controls. Test the native LAN frontend with the official emulator and the physical Bar, including wake, Wi-Fi loss, transitions between modes, physical controls, both displays, animation, speaker, and LEDs. [Official BUSY Bar Emulator](https://github.com/busy-app/busybar-emulator)

## Repository and publishing
Keep the root README as the app index. The proposed `codex-companion/host/` contains the host process and Codex adapters. If adding a catalog app, put its independently buildable project and lockfile in `codex-companion/bar/`, with its own `src/appmeta/manifest.json`, settings, assets and screenshots. Its catalog record can use `sourcecode.location.subdir: codex-companion/bar`, as the published Claude app does with `subdir: app`. The catalog builds that directory at the listed commit and expects a public source repository, open-source license, lockfile, app metadata, and a 72×16 front screenshot. Document host setup within the app folder so catalog users can find it. [Catalog contribution guide](https://github.com/busy-app/busy-apps-catalog/blob/main/CONTRIBUTING.md)

## Local checks behind this assessment
Read-only checks on `10.0.4.20` returned transport `usb`, firmware `1.5.1` and API `27.16.0`. A passive `/api/status/ws` subscription yielded binary frames. The firmware source establishes the input event format. Physical button timing and visual playback still need hardware testing. Both screen endpoints declared `image/bmp` and returned base64 pixels. Curl successfully read and decoded 3,456 bytes from the front and 6,400 bytes from the back. Node 26 `fetch` reported a response length mismatch during the screen check, so exercise the selected capture client as part of hardware testing. [BUSY screen-capture note](https://raw.githubusercontent.com/busy-app/agents/main/start.md)

The installed CLI reports `0.174.0`. ChatGPT Desktop reports `26.1201.41126` and bundles `0.174.0-alpha.17`. The generated bindings with experimental fields enabled were used to check the wire contract. An initial isolated test found that a second client could change the settings of the owning server’s chat, and that resuming a new chat before its first rollout existed returned “no rollout found”. The USB dashboard has also read the signed-in account's quota and rendered the weekly-only layout on the connected Bar.
