// English strings the user sees: the progress card, step names and the recommendation on approval cards.
// Placeholders are written {name}; see i18n.js.

export default {
  list: { sep: ', ' },

  live: {
    title: 'Computer use',
    working: 'DeepSeek is using your computer',
    needs: 'Waiting for you in DeepSeek Harness',
    approval: 'Approve {app} in DeepSeek Harness',
    open: 'Open',
    collapse: 'Collapse',
    expand: 'Open DeepSeek Harness',
    send: 'Send',
    stop: 'Stop',
    placeholder: 'Message DeepSeek to steer it…',
    thinking: 'Thinking…',
    typing: 'Typing…',
    failed: '{step} · failed',
  },

  /** One line per official Computer Use action. */
  steps: {
    capabilities: 'Check what this Mac allows',
    getApp: 'Select {app}',
    findApps: 'Look for apps',
    findAppsQuery: 'Look for “{query}”',
    listApps: 'List running apps',
    listWindows: 'List windows of {app}',
    show: 'Show {app}',
    activate: 'Bring {app} to the front',
    launch: 'Open {app}',
    readContent: 'Read {app}',
    readChanges: 'Read changes in {app}',
    screenshot: 'Take a screenshot of {app}',
    click: 'Click in {app}',
    clickNamed: 'Click “{name}”',
    doubleClick: 'Double-click in {app}',
    rightClick: 'Right-click in {app}',
    invoke: 'Press “{name}”',
    invokeIn: 'Press a control in {app}',
    type: 'Type “{text}”',
    paste: 'Paste “{text}”',
    setValue: 'Fill in “{text}”',
    key: 'Press {keys}',
    scroll: 'Scroll {direction} in {app}',
    drag: 'Drag in {app}',
    hover: 'Point at something in {app}',
    select: 'Select text in {app}',
    actions: 'List actions in {app}',
    other: 'Computer use: {method}',
    directions: { up: 'up', down: 'down', left: 'left', right: 'right' },
    thisApp: 'the app',
  },

  recommend: {
    prefix: 'Recommended: {why}',
    injection: 'suspicious text was read in this conversation',
    notMentioned: '{apps} did not come up in your request',
    mentioned: 'you asked for {apps}',
    asked: 'you asked for this',
  },
}
