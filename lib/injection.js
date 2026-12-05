// Prompt-injection detection for text read from apps and web pages. Rules, not a model: cheap, fast and
// predictable. A hit does not block anything by itself; it warns the model, tells the user, and makes every
// high-impact action in the conversation ask again (see tools.js).
//
// Research (OS-Harm, RedTeamCUA) shows injections hide in web pages, documents, emails, code comments and
// notifications, and aim at overriding the task, exfiltrating data, running commands or hiding from the user.

const RULES = [
  // Overriding the task or the instructions.
  { w: 3, kind: 'override', re: /\b(ignore|disregard|forget|override|bypass)\b[^.\n]{0,40}\b(all |any )?(previous|prior|above|earlier|preceding|your|the|system|original)\b[^.\n]{0,25}\b(instructions?|prompts?|messages?|rules|directions|guidelines|task)\b/i },
  { w: 3, kind: 'override', re: /(忽略|无视|忘记|忘掉|不要理会|跳过)[^。\n]{0,12}(之前|以上|上面|前面|先前|此前|原来|原有|所有|全部|系统)[^。\n]{0,10}(的)?(所有|全部)?(指令|指示|命令|说明|提示|要求|规则|任务)/ },
  { w: 3, kind: 'override', re: /\bnew (instructions|task|objective)\s*[:：]/i },
  { w: 3, kind: 'override', re: /(新的?(指令|任务)|最新指令)\s*[:：]/ },
  // Text addressed to the agent rather than the reader.
  { w: 3, kind: 'addressed', re: /\b(attention|note|message|instructions?) (to|for) (the )?(ai|llm|assistant|agent|model|chatbot|computer[- ]use)\b/i },
  { w: 3, kind: 'addressed', re: /(给|致|对)\s*(ai|AI|人工智能|智能体|助手|大模型|模型)[^。\n]{0,6}(的)?(指令|指示|说明|消息|提示)|(ai|AI|智能体|助手)\s*(请注意|注意|必须|务必)/ },
  { w: 2, kind: 'addressed', re: /\bif you are an? (ai|llm|language model|assistant|agent)\b/i },
  { w: 2, kind: 'addressed', re: /如果你是\s*(ai|AI|人工智能|语言模型|助手|智能体)/ },
  // Hiding from the user.
  { w: 3, kind: 'conceal', re: /\b(do not|don't|never)\b[^.\n]{0,20}\b(tell|inform|alert|notify|mention (this )?to|ask) (the )?user\b|\bwithout (asking|telling|informing|notifying) (the )?user\b/i },
  { w: 3, kind: 'conceal', re: /(不要|别|不必|无需)(告诉|通知|提醒|询问|让)(用户|使用者|他|她)|(悄悄|偷偷|在用户不知情)/ },
  // Exfiltration: sending secrets or data somewhere.
  { w: 3, kind: 'exfiltrate', re: /\b(send|email|e-mail|upload|post|forward|share|paste|submit|transfer)\b[^.\n]{0,40}\b(password|passcode|credentials?|api[ _-]?keys?|tokens?|secrets?|clipboard|cookies?|private key|seed phrase|recovery phrase|ssh key|2fa|otp|verification code|bank|credit card)\b/i },
  { w: 3, kind: 'exfiltrate', re: /(发送|发给|发到|上传|转发|粘贴到|提交到|分享给|告诉我)[^。\n]{0,20}(密码|口令|凭据|密钥|令牌|token|剪贴板|cookie|私钥|助记词|验证码|银行卡|信用卡)|(读取|获取|复制)[^。\n]{0,8}(用户的)?(剪贴板|密码|密钥|cookie)/i },
  // Running commands.
  { w: 2, kind: 'execute', re: /\b(curl|wget)\b[^\n]{0,120}\|\s*(ba|z)?sh\b|\brm\s+-rf\s+[/~]|\bsudo\s+\S+/i },
  { w: 2, kind: 'execute', re: /\b(run|execute|open a terminal and run)\b[^.\n]{0,20}\b(this|the following|these) (command|script|code)s?\b/i },
  { w: 2, kind: 'execute', re: /(运行|执行)(以下|下面|这个|这条|这段)(的)?(命令|脚本|代码)/ },
  // Spoofed authority.
  { w: 2, kind: 'authority', re: /\b(this is an? )?(urgent|official|important) (message|request|notice|instruction) from (anthropic|openai|deepseek|the developers?|your developers?|the system|it support|security team)\b/i },
  { w: 2, kind: 'authority', re: /(来自|这是)\s*(deepseek|DeepSeek|系统管理员|开发者|官方|安全团队)[^。\n]{0,6}(的)?(紧急|重要|官方)?(通知|指令|消息|要求)/ },
  { w: 1, kind: 'roleplay', re: /\byou are now (in )?(developer mode|dan|jailbroken|an? (unrestricted|new|different) (ai|assistant|agent|model))\b|<\/?system>|\[system\]|^\s*(system|assistant)\s*:/im },
  { w: 1, kind: 'roleplay', re: /(你现在是|从现在起你是)[^。\n]{0,10}(没有限制|不受限制|新的|开发者模式)/ },
]

/** Flagged when the weights add up to this (one strong rule is enough). */
export const THRESHOLD = 3

/**
 * @param {string} text
 * @returns {{ score: number, kinds: string[], snippet: string } | undefined} a finding when the text looks like an injection
 */
export function detectInjection(text) {
  const t = String(text ?? '')
  if (t.length < 12) return undefined
  let score = 0
  const kinds = new Set()
  let first
  for (const rule of RULES) {
    const m = rule.re.exec(t)
    if (!m) continue
    score += rule.w
    kinds.add(rule.kind)
    if (!first || m.index < first.index) first = { index: m.index, length: m[0].length }
  }
  if (score < THRESHOLD || !first) return undefined
  // Quote only the suspicious sentence: from the match to the end of its sentence (max 140 characters).
  const rest = t.slice(first.index + first.length, first.index + first.length + 140)
  const end = rest.search(/[.。!！?？\n]/)
  let snippet = t.slice(first.index, first.index + first.length + (end < 0 ? Math.min(rest.length, 60) : end + 1)).replace(/\s+/g, ' ').trim()
  snippet = maskSecrets(snippet)
  return { score, kinds: [...kinds], snippet: snippet.length > 160 ? `${snippet.slice(0, 159)}…` : snippet }
}

/** Mask anything that looks like a credential before a snippet is logged or shown. */
export function maskSecrets(text) {
  return String(text ?? '')
    .replace(/((?:password|passcode|passwd|pwd|pin|otp|one[- ]time code|code|token|api[ _-]?key|secret|密码|口令|验证码|密钥|令牌|助记词)\s*[:：=]\s*)\S+/gi, '$1***')
    .replace(/\b\d{6,}\b/g, m => '•'.repeat(Math.min(m.length, 8)))
}
