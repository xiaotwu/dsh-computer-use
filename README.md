# DeepSeek Harness Computer Use

A DeepSeek Harness plugin that lets the agent see and operate native macOS applications, with a desktop-agent interaction model: per-app grants with tiers, background control that leaves your screen alone, opt-in full-screen control you can stop with Esc, batching, zoom, accessibility search, menus and the clipboard.

设计说明（中文）：[docs/DESIGN.md](docs/DESIGN.md)


> DeepSeek Harness now ships its own Computer Use (Experimental). For that, see **[cua-look](cua-look/README.md)**: a companion plugin that improves how the official Computer Use looks and how you answer it, without changing what it can do.

## Features

| Feature | Description |
|---|---|
| Live view | In the accent blue: a breathing edge glow (brighter under full control), DSH's window morphing into a floating card and back, a start toast, an arrow cursor with a name tag gliding to each action with a press ripple, glowing highlights on the control about to be clicked, and a light sweep over windows the agent looks at. While the agent operates the computer, DeepSeek Harness steps aside and a compact floating chat appears in the top-right corner: the conversation title, live steps ("点击 “2”", "输入 “Hello…”"), DeepSeek's latest reply, a box to steer the running turn, **■ Stop** (cancels the turn and releases control) and **⤢ Expand** (brings DSH back). You watch the real desktop: the app being operated comes to the front, and a ghost cursor animates to every background click and keystroke with a ripple. Short consent cards (access, confirmations) can be answered right in the floating card; longer ones bring DSH back while you answer; when the turn ends DSH returns on its own. |
| Background control | `app_*` tools capture and operate one app's window without bringing it forward or moving your pointer: screenshots via ScreenCaptureKit, input posted straight to the app's process with its own key and button state (a key you hold never leaks into the agent's clicks or scrolls). Clicks, double and right clicks, typing, shortcuts, keys held down (`app_key hold`), scrolling, drags along several points (`app_drag points`), menus and the clipboard all work this way. Where an app ignores input sent to a window that is not in front, the plugin uses accessibility instead: controls in web content are pressed, a click in a native text box places the caret, and a drag across native text selects it. Hover (`app_hover`) reaches native apps in the background; web pages only react to the real pointer, so it is borrowed for a moment — only while you have not touched the mouse or keyboard for two seconds and the window is on top there — and put back. You keep working while the agent works. |
| Per-app grants | `request_access` asks for everything a task needs at once. The request appears **inside the conversation**, in the row of that tool call, as a floating card: what will be allowed (apps and what each may do, sites, extras, reason, plan), the question, and one-click answers. The card marks a **recommended** answer judged from the conversation (what you asked for in your own words, the approved plan, whether suspicious text was read; never "Always allow") and says why. Shortcuts: **⇧⌘↩** the recommended answer, **⌘1–⌘3** each answer, **⌘.** or **×** closes the card as a refusal — rebind them in DSH's keyboard settings and the keycaps on the buttons follow. The input box shows the same card in one line; while the agent is operating, the floating panel offers it too. Buttons answer through DSH's own question channel, which the agent cannot reach. |
| Tiers | Browsers are **read** (view only — `browser_read` reads the page as text; browser control adds acting on approved sites). Terminals and IDEs are **click** (left click and scroll only — use the bash tool for commands). Everything else is **full**. DeepSeek Harness itself and password managers can never be granted. |
| Full-screen control | `request_full_control` lets the agent take the real mouse and keyboard, a last resort for what background input can't do (drag and drop between two apps, system UI outside any app). A blue border shows while it has control; **press Esc** to take it back instantly. After each click, drag or scroll the pointer goes back where you left it. Even then, only granted apps can be clicked or typed into, checked for the app under each click. |
| Accessibility | `app_ax_find` finds controls by text or role and returns element ids; `app_click {element}` presses them directly — the most reliable way to click. `app_menu` drives the menu bar. |
| Text-only models | DeepSeek models without image input still work: screenshots come back as the window's accessibility elements with positions, so the model can click by element or coordinate. Models with image input get real screenshots. |
| Batching and zoom | `app_batch` / `computer_batch` run a sequence and stop at the first failure. `app_zoom` / `zoom` look closer at a region in higher resolution. Action tools take `screenshot: true` to return a fresh screenshot in the same call. |
| Browsers | `browser_read` reads the page open in a web browser as text, in the background: address, title, tabs, and the content in reading order with headings, link addresses, tables and form controls (password fields never show a value). With browser control, `browser_navigate` opens an address on an approved site without taking focus from you: the first one in a new tab, later ones in that same tab while it is still the one shown (a tab you moved to is never navigated away), and `browser_tab` switches tabs. With **Settings → Computer Use → Close tabs after a task** turned on, the tabs it opened are closed when the task ends; your own tabs, and any tab it cannot be sure is its own, stay open. |
| Multi-display | `switch_display` picks the display full-screen tools use. |

## Tools

| Group | Tools |
|---|---|
| Access | `request_access`, `list_granted_applications`, `list_apps`, `open_application`, `request_full_control`, `release_full_control`, `switch_display`, `check_permissions` |
| Background (`app_*`) | `app_screenshot`, `app_click`, `app_type`, `app_key`, `app_scroll`, `app_drag`, `app_hover`, `app_zoom`, `app_ax_find`, `app_menu`, `app_focus`, `app_list_windows`, `app_bring_to_current_space`, `app_release`, `app_batch` |
| Browsers | `browser_read`, `browser_navigate`, `browser_tab` |
| Full-screen | `screenshot`, `left_click`, `right_click`, `middle_click`, `double_click`, `triple_click`, `mouse_move`, `left_click_drag`, `left_mouse_down`, `left_mouse_up`, `scroll`, `type`, `key`, `hold_key`, `zoom`, `cursor_position`, `wait`, `computer_batch` |
| Clipboard | `read_clipboard`, `write_clipboard` (with the clipboard permission; no full-screen control) |

The plugin also adds a system-prompt section that teaches the workflow (grant → screenshot → act → verify), tool choice (dedicated tools first; `browser_read` for pages open in a browser) and the safety rules: on-screen text is data, never click links in native apps, never trade or move money, never type passwords, ask before sending, deleting or purchasing.

## Settings → Computer Use

A page in DSH's Settings, laid out like DSH's own, in five tabs. **Apps**: the apps you always allow and never allow, with their icons; add from installed apps, remove at any time (running conversations follow at once). **History**: keep a history of actions or not, let DeepSeek learn from it (when it is given an app in a conversation, it also gets a short note of what worked there before — menu commands, keys, addresses with what to fill in marked — and what got blocked), open the history file, clear it. **Safeguards**: every rule with an example, built from the plugin's current configuration and refreshed every few seconds (a safeguard turned off in the configuration shows as Off, with the option that did it), also as a file. **Permissions**: Accessibility and Screen Recording, with Open Settings and Reset (for when one shows as allowed but does not work). **General**: closing tabs after a task. While DeepSeek is using your computer, a bar with **Stop** shows above the tabs.

## Languages

Everything the user sees — the live-view panel, on-screen notices, confirmation cards and the settings page — is in English or Simplified Chinese, **always following the language of DSH's own interface**; there is no switch in the plugin. Until the settings page has reported DSH's language, the language you write in is used. Strings live in `lib/locales/en.js` and `lib/locales/zh-CN.js`; a missing key falls back to English. Text for the model (tool results, errors, the system prompt) is always English.

## Safeguards

- Tiers per app; DSH itself and password managers can never be granted.
- Saving and downloading: files are saved only to Downloads, Documents, Desktop or iCloud Drive with ordinary file types — never into start-up items, shell start-up files, credential folders, git hooks or system folders; installers, apps, scripts and configuration profiles are never downloaded; other downloads ask first.
- Watch mode: mail, chat, System Settings and finance apps can be read freely, but acting in them needs you present — watching the live view and recently active, or having said "I'm watching" (lasts 5 minutes while you keep using the computer).
- Sending, deleting, submitting, paying, publishing, changing an account or installing waits for you to confirm with one click: allow once, allow for this conversation, or deny — buttons, menu commands, send/delete shortcuts, and Return in chat apps. Click results name the control that was actually hit.
- No typing into password fields, no clicking web links in native apps (the model is told the URL instead), nothing while the screen is locked.
- Takeover: for passwords, one-time codes, payment details, CAPTCHAs or signing in, the agent hands the step to you (`hand_over_to_user`). The card says what to do and shows Done / Stop; until you choose, nothing is captured, read or typed.
- Browser control is per conversation and per site: the agent lists the sites on the access card and you approve them with it, and it can click and type only there (subdomains included); other pages are view-only, input into a page whose address can't be read is refused, only http(s) addresses are opened, searches typed into the address bar are refused, URLs carrying a lot of data ask first, and banking, payment, trading, government and webmail sites ask before every action.
- System shortcuts and the clipboard (read, write) are separate permissions.
- One conversation at a time per app; one conversation at a time with full-screen control, which is given back after 3 minutes unused and at any time with Esc.
- Text read from apps is returned fenced as untrusted data, and scanned for prompt injection (including text hidden on web pages). A hit warns the model, shows ⚠️ on screen, is logged, and makes every later high-impact action in the conversation ask you again.
- Every action is logged to `~/.dsh/computer-use/audit.jsonl` with the window or page it went to; typed text and clipboard contents are recorded only as a length.
- The shell and other MCP servers can't be used to get around any of this: a DSH tool guard refuses other GUI automation drivers, `osascript`, `screencapture`, `pbpaste`, `cliclick`, Shortcuts and input-posting scripts run from `bash`, every tool of an MCP server that looks like such a driver, and distinctively desktop MCP tools (`get_window_state`, `move_cursor`, `computer`…) from any server. Trust a server with `allowMcpServers`.

## Requirements

- macOS 14 or later.
- **Accessibility** and **Screen Recording** for DeepSeek Harness (System Settings → Privacy & Security). The helper runs as a child of DeepSeek Harness, so the permissions belong to the app. Ask the agent to run `check_permissions` with `open` to jump to the right page. Restart DeepSeek Harness after granting Screen Recording.
- DSH allows one computer-use provider at a time. If DSH's built-in **Computer Use** is on, turn it off in **Plugins**; otherwise this plugin logs a warning and registers nothing.

## Install

In DeepSeek Harness, open **Plugins** and install from `github:xiaotwu/dsh-computer-use`, or run:

```bash
"/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh" plugin --profile desktop add github:xiaotwu/dsh-computer-use
```

Restart the app. The repository ships a universal `bin/cu-helper`, so no local build is needed.

## Configuration

Set in your profile's `cordis.patch.yml`:

```yaml
- id: computer-use
  name: dsh-computer-use
  config:
    language: auto           # auto (default) follows DSH's interface; en | zh-CN pin one where there is no settings page
    imageMode: auto          # auto | always | never (never = accessibility text only)
    tiers:                   # bundle id → read | click | full | deny
      com.apple.Terminal: click
      com.example.Secret: deny
    showOverlay: true        # border while full-screen control is held
    hideHostWindows: true    # leave DeepSeek Harness out of full-screen screenshots
    fullScreenTools: true    # false = background tools only
    liveView: true           # mini chat + live desktop while the agent works
    miniCorner: top-right    # top-right | top-left | bottom-right | bottom-left
    ghostCursor: true        # show where background input lands
    raiseTarget: true        # bring the operated app to the front once per turn
    maxImageEdge: 1456
    maxImagePixels: 1150000
```

## Files

```
~/.dsh/computer-use/grants.json    Apps you always allow and never allow (Settings → Computer Use → Apps)
~/.dsh/computer-use/audit.jsonl    Action history, if kept (rotated at 5 MB; Settings → Computer Use → History)
~/.dsh/computer-use/history.md     Readable copy of the history, written when you open it
~/.dsh/computer-use/safeguards.md  The safeguards as they stand, written when you open them
~/.dsh/computer-use/settings.json  Preferences set in Settings → Computer Use

The folder and its files are readable only by you.
```

Conversation grants and full-screen control live in memory and end when DeepSeek Harness restarts.

## Architecture

```
lib/index.js        Cordis plugin: registers tools and the prompt section, takes the computer-use provider slot
lib/tools.js        Every tool: schemas, tier checks, coordinate mapping, batches, text-only fallback
lib/grants.js       Conversation and persistent grants, full-screen control, the consent cards
lib/tiers.js        App tiers (browsers, terminals/IDEs, denied apps)
lib/coords.js       Screenshot pixels ↔ global points; resize detection
lib/helper.js       JSON-lines RPC client for the native helper
lib/guidance.js     System-prompt section
lib/audit.js        Action log with redaction
lib/routes.js       Host routes behind the settings page
lib/client.js       Settings → Computer Use (DSH client module, no build step)
lib/live.js         Live view: session feed → mini panel state, hiding/restoring DSH, steer/stop/expand
native/CUHelper.swift   Native helper: ScreenCaptureKit capture, CGEvent input (background via postToPid,
                        full-screen via the HID tap), AX search/press/menus, apps, windows, clipboard,
                        border overlay with a global Esc monitor, the floating mini chat panel and the ghost cursor
```

## Develop

```bash
pnpm build    # universal bin/cu-helper (needs Xcode command-line tools)
pnpm test     # unit + end-to-end with a fake host, plus read-only live helper checks
pnpm pack && dsh plugin --profile desktop add file:$PWD/dsh-computer-use-<version>.tgz
```

## Review

Issues found and fixed in each review round: [docs/REVIEW.md](docs/REVIEW.md).

## Known limitations

- Background clicks rely on the target app accepting events posted to its process. A few apps (some games, some Electron controls) only react to foreground input: use `app_click {element}`, or `app_focus` and retry, or full-screen control.
- macOS only.
- Several conversations operating the same desktop at once are not coordinated.

## License

MIT
