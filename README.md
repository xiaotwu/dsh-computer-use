# dsh-cua-look

**English** | [简体中文](README.zh-CN.md)

A look-and-feel companion for DeepSeek Harness's official **Computer Use (Experimental)**. It changes how Computer Use looks and how you answer it, and nothing about what it can do.

## What it adds

| | |
|---|---|
| Approval card | When Computer Use asks to use an app, a floating card appears **in the conversation**, right after the steps that asked (outside their collapsible group), in place of the official one (the input area keeps a one-line pointer to it; if the page's layout is not what the plugin expects, the card shows in the input area instead): the app's icon and name, the official question, a **recommended answer** judged from what you asked for in your own words ("Always allow" is never recommended), and a short note on what allowing means. Answer with one click or the keyboard: **⇧⌘↩** the recommended answer, **⌘1–⌘3** each answer, **⌘.** or **×** denies. Rebind them in DSH's keyboard settings; the keycaps on the buttons follow. |
| Progress card | While Computer Use works, its steps appear in a compact card in a corner of the screen ("Select Chess", "Click “New Game”", "Press ⌘N"), with DeepSeek's latest reply, a box to steer the running turn, **Stop** and **Expand**. If you were looking at DeepSeek Harness when it started, the window folds into the card and grows back when the turn ends; if you were working elsewhere, the card appears without taking your focus. When an approval waits, the card shows it with the same answers (allow for this conversation, always allow, deny) and the recommendation, so you can answer right there or in DeepSeek Harness; the answer goes to the official question exactly as a click on its card would. |
| Keycaps | Key presses show briefly as keycaps at the bottom of the screen. |
| Settings | **Settings → Computer Use Look**: turn the progress card, folding DeepSeek Harness into it, and the recommended answer on or off. |

Everything follows DeepSeek Harness's interface language (English or Simplified Chinese).

## What it does not do

- It registers no tools and is not a Computer Use provider.
- It answers approvals only with the official answers, through the same pending question the official card uses; consent, app permissions and every Computer Use action stay as the official plugin has them.
- Its native helper only draws (the card, the glow, keycaps). It sends no input, takes no screenshots of other apps and reads no accessibility trees.

## Requirements

- DeepSeek Harness with the official Computer Use bundle (`@deepseek-ai/dsh-cua-bundle`) enabled.
- macOS for the progress card; the approval card works wherever DeepSeek Harness runs.

## Install

In DeepSeek Harness, open **Plugins** and install from `github:xiaotwu/dsh-cua-look`, or run:

```bash
"/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh" plugin --profile desktop add github:xiaotwu/dsh-cua-look
```

Then restart DeepSeek Harness: a newly installed plugin's page part loads when the app starts. The repository ships a universal `bin/look-helper`, so no local build is needed.

## Configuration

```yaml
- id: cua-look
  name: dsh-cua-look
  config:
    miniCorner: top-right   # top-right | top-left | bottom-right | bottom-left
    liveIdleMs: 300000      # close the progress card after this long without activity
    language: auto          # auto follows DSH; en | zh-CN pin one
```

Settings you change on the settings page are kept in `~/.dsh/cua-look/settings.json`.

## Development

```bash
pnpm build   # universal bin/look-helper (needs Xcode command-line tools)
pnpm test
```

## License

MIT
