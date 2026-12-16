/**
 * 把 JReleaser / 子进程日志里的英文报错翻成「大白话」诊断卡片（中英双语）。
 *
 * 规则说明：
 * - 匹配大小写不敏感；只匹配下方已证实常见的关键词，不发明不存在的错误。
 *   全部关键词匹配规则（test）与去重/截断逻辑保持原样不变。
 * - 每条规则同时提供 zh / en 两套 title/detail/action；英文为地道表述，
 *   不直译中文稿的括号结构。
 * - `translateError(line, locale)` 命中返回第一条诊断，未命中返回 `null`。
 * - `translateErrors(lines, max, locale)` 汇总多条日志：按标题（id）去重、
 *   最多返回 max 条。locale 默认 zh 以兼容旧调用；Pipeline 传入当前语言，
 *   语言切换时已显示诊断会随 locale 变化即时重译。
 */

export type ErrorDiagnostic = {
  /** 稳定标识，用于去重。 */
  id: string
  /** 卡片标题（一句话结论）。 */
  title: string
  /** 详细解释（发生了什么）。 */
  detail: string
  /** 建议动作（下一步做什么）。 */
  action: string
}

export type ErrorLocale = 'zh' | 'en'

type LocalizedDiagnostic = Omit<ErrorDiagnostic, 'id'>

type Rule = {
  id: string
  test: (lowerLine: string) => boolean
  zh: LocalizedDiagnostic
  en: LocalizedDiagnostic
}

const RULES: Rule[] = [
  {
    id: 'upload-timeout',
    test: (l) => l.includes('sockettimeoutexception') || l.includes('read timed out'),
    zh: {
      title: '上传安装包超时',
      detail: '等待服务器响应的时间超过了限制。',
      action: '上传安装包超时，请检查网络连接、开启代理 TUN 模式，或稍后重试。',
    },
    en: {
      title: 'Installer upload timed out',
      detail: 'The server did not respond within the allowed time.',
      action: 'Check your network connection, enable TUN mode in your proxy, or try again later.',
    },
  },
  {
    id: 'unauthorized-401',
    test: (l) => l.includes('401') || l.includes('unauthorized') || l.includes('bad credentials'),
    zh: {
      title: 'Token 失效或权限不足（401）',
      detail: 'GitHub 认为这次请求没有合法身份：要么 Token 已过期/被删除，要么这个 Token 没有操作目标仓库的权限。',
      action: '到「密钥管理」重新粘贴一个有效的 GitHub Token 并保存；确认 Token 已勾选目标仓库所需的权限（读写该仓库内容与 Release）。',
    },
    en: {
      title: 'Your access token may have expired or lacks permission (401)',
      detail: 'GitHub rejected this request as unauthenticated: the token may have expired or been deleted, or it does not have permission to act on the target repository.',
      action: 'Open “Keys”, paste a valid GitHub token, and save it. Make sure the token has the permissions the target repository needs (read/write repository contents and releases).',
    },
  },
  {
    id: 'tag-exists',
    test: (l) => l.includes('tag already exists') || (l.includes('already exists') && l.includes('tag')),
    zh: {
      title: '版本 Tag 已存在',
      detail: '远程仓库里已经有了这个版本号对应的 Tag，Release 创建被拒绝了。',
      action: '换一个新的版本号（在「项目配置」改 version 后重新保存），或先去 GitHub 删除同名 Tag 再重新发布（确认是误发再删，不要删错版本）。',
    },
    en: {
      title: 'That version tag already exists',
      detail: 'The remote repository already has a tag for this version, so the release was rejected.',
      action: 'Use a new version number (edit it on the “Project” page and save), or delete the duplicate tag on GitHub first and release again. Only delete it if you are sure it was a mistake — do not delete the wrong version.',
    },
  },
  {
    id: 'no-artifacts',
    test: (l) => l.includes('no artifacts') || (l.includes('artifact') && l.includes('not found')),
    zh: {
      title: '未找到产物文件',
      detail: '流水线跑到打包/发布阶段时，没有找到要上传的产物文件。常见原因是配置里写的相对路径和项目目录对不上，或者产物还没构建出来。',
      action: '回「项目配置」确认产物文件已通过文件对话框重新添加且路径无误（产物要真实存在于项目目录下），并确认已先完成本地构建再发布。',
    },
    en: {
      title: 'No artifact files were found',
      detail: 'When the pipeline reached the packaging/release stage, the files to upload could not be found. The relative paths in the config may not match the project folder, or the artifacts have not been built yet.',
      action: 'Go back to “Project” and re-add the artifact files with the file picker so the paths are correct (the files must really exist inside the project folder). Build locally first, then release.',
    },
  },
  {
    id: 'token-env-missing',
    test: (l) =>
      (l.includes('token') && (l.includes('must not be blank') || l.includes('not set') || l.includes('missing') || l.includes('empty'))) ||
      (l.includes('jreleaser_github_token') && l.includes('blank')),
    zh: {
      title: '缺少 GitHub Token',
      detail: '运行时没有拿到可用的 GitHub Token（未在密钥管理里保存，或钥匙串里读不到），发布类操作无法执行。',
      action: '先到「密钥管理」粘贴并保存 GitHub Token，确认页面显示「已保存」后再回流水线重试。',
    },
    en: {
      title: 'No GitHub token is available',
      detail: 'No usable GitHub token was found at runtime (it was never saved under “Keys”, or it could not be read from the system keychain), so release operations cannot run.',
      action: 'Save a GitHub token under “Keys” first, confirm the page shows “saved”, then go back to the pipeline and try again.',
    },
  },
  {
    id: 'missing-required',
    test: (l) =>
      l.includes('missing required') ||
      l.includes('required property') ||
      l.includes('must not be blank'),
    zh: {
      title: '配置缺少必填项',
      detail: '配置文件里有必填字段没填（或填了空值），引擎在校验阶段直接停了。日志里通常会写明是哪个字段为空（如 project.copyright、project.java.group.id）。',
      action: '按日志点名的字段回「项目配置」补齐：项目名/版本号/owner/repo 必填；引擎还要求 Java groupId、copyright、authors、license、links.homepage、links.documentation（表单里已有「项目元数据」区）。',
    },
    en: {
      title: 'Required configuration is missing',
      detail: 'A required field in the config is blank or missing, so the engine stopped during validation. The log usually names the empty field (for example project.copyright or project.java.group.id).',
      action: 'Fill in the field named in the log on the “Project” page: project name, version, repository owner, and repository name are required; the engine also requires the Java group id, copyright, authors, license, homepage link, and documentation link (see the “Project metadata” section of the form).',
    },
  },
  {
    id: 'env-var-missing',
    test: (l) => l.includes('environment variable') && (l.includes('not set') || l.includes('missing') || l.includes('must not be blank')),
    zh: {
      title: '缺少环境变量',
      detail: '引擎需要某个环境变量但它当前为空（日志里一般会点名变量名，例如 Token、签名相关变量）。',
      action: '按日志点名的变量去补：Token 类变量在「密钥管理」保存即可由后端注入；签名类变量确认已在系统环境中设置，不要把明文值写进 YAML。',
    },
    en: {
      title: 'A required environment variable is missing',
      detail: 'The engine needs an environment variable that is currently empty. The log usually names it (for example a token or signing variable).',
      action: 'Set the variable named in the log: saving a token under “Keys” lets the backend inject it automatically; for signing variables, set them in your system environment and never write plaintext secrets into the config file.',
    },
  },
  {
    id: 'command-not-found',
    test: (l) =>
      l.includes('command not found') ||
      l.includes('no such file or directory') && (l.includes('jreleaser') || l.includes('java')) ||
      l.includes('cannot find') && l.includes('binary'),
    zh: {
      title: '命令不存在（找不到可执行文件）',
      detail: '流水线要调用的程序在当前环境里找不到，通常是内置引擎资源缺失，或系统里缺少运行所需的 Java。',
      action: '先点「检测内置引擎」确认版本能读出来；若仍失败，重新拉取内置引擎资源（scripts/download-jreleaser.sh）或检查本机 Java 是否可用。',
    },
    en: {
      title: 'A required command was not found',
      detail: 'The pipeline could not find a program it needs to run — usually the built-in engine resources are missing, or Java is not available on this machine.',
      action: 'Choose “Check built-in engine” to confirm the version can be read. If it still fails, re-download the built-in engine resources (scripts/download-jreleaser.sh) or check that Java is available.',
    },
  },
  {
    id: 'network-failure',
    test: (l) =>
      l.includes('connection refused') ||
      l.includes('connect timed out') ||
      l.includes('connection timed out') ||
      l.includes('unknownhostexception') ||
      l.includes('network is unreachable') ||
      l.includes('failed to connect'),
    zh: {
      title: '网络连接失败',
      detail: '发布时连不上 GitHub 或目标服务器：可能是本机断网、代理/DNS 异常，或目标服务临时不可达。',
      action: '检查本机网络与代理设置后重试；若浏览器能打开 github.com 但这里仍失败，多半是代理只对浏览器生效，需让命令环境也走同一代理。',
    },
    en: {
      title: 'Network connection failed',
      detail: 'The release could not reach GitHub or the target server: this machine may be offline, the proxy or DNS may be misconfigured, or the target service is temporarily unreachable.',
      action: 'Check your network and proxy settings, then try again. If github.com opens in your browser but still fails here, the proxy probably only applies to the browser — make the command environment use the same proxy.',
    },
  },
  {
    id: 'permission-denied',
    test: (l) => l.includes('permission denied') || l.includes('access denied') || l.includes('403'),
    zh: {
      title: '权限被拒绝（Permission Denied / 403）',
      detail: '操作系统或 GitHub 拒绝了这次操作：本地多半是项目目录不可写，远端多半是 Token 权限不够或仓库保护规则不允许。',
      action: '本地路径：确认所选项目目录可正常读写（不要选系统目录）。远端：检查 Token 是否对目标仓库有写权限，以及仓库分支保护规则是否拦截。',
    },
    en: {
      title: 'Permission denied (403)',
      detail: 'The operating system or GitHub refused this operation: locally the project folder may not be writable; remotely the token may lack write access or a branch-protection rule may be blocking it.',
      action: 'For local paths, make sure the chosen project folder is readable and writable (do not pick a system folder). For remote failures, check that the token can write to the target repository and that branch-protection rules are not blocking the release.',
    },
  },
  {
    id: 'checksum-error',
    test: (l) => l.includes('checksum') && (l.includes('fail') || l.includes('error') || l.includes('invalid') || l.includes('mismatch')),
    zh: {
      title: '校验和（Checksum）计算/校验失败',
      detail: '生成或核对文件校验和时出错：常见是产物文件在计算期间被修改、路径指向了不存在的文件，或算法配置不被支持。',
      action: '确认产物文件已构建完成且不再变动，重新在「项目配置」里添加一次产物路径，然后重新预演（Dry-Run）看是否复现。',
    },
    en: {
      title: 'Checksum generation or verification failed',
      detail: 'Something went wrong while generating or checking file checksums: an artifact may have changed during the calculation, a path may point to a missing file, or the configured algorithm may be unsupported.',
      action: 'Make sure the artifacts are fully built and no longer changing, re-add their paths on the “Project” page, then run a dry run again to see whether it reproduces.',
    },
  },
  {
    id: 'sign-error',
    test: (l) => l.includes('sign') && (l.includes('fail') || l.includes('error') || l.includes('invalid') || l.includes('missing') || l.includes('password')),
    zh: {
      title: '签名（Sign）失败',
      detail: '对产物进行签名时失败：常见是签名密钥/口令未配置、密钥文件缺失，或签名工具调用异常。',
      action: '确认签名相关环境变量已设置（不要把口令写进 YAML）；若本轮不需要签名，可先用预演确认其余阶段正常，再逐项排查签名配置。',
    },
    en: {
      title: 'Signing failed',
      detail: 'Signing the artifacts failed: the signing key or password may not be configured, the key file may be missing, or the signing tool errored.',
      action: 'Make sure the signing environment variables are set (never put passwords in the config file). If signing is not needed this run, use a dry run to confirm the other stages pass, then troubleshoot the signing setup separately.',
    },
  },
]

// 单次预过滤正则：覆盖所有规则必含的错误/异常关键词，正常信息日志（含 artifact/tag/sign/checksum）直接跳过 toLowerCase() 与规则遍历。
const PREFILTER_RE =
  /timeout|timed out|401|403|unauthorized|bad credentials|already exists|no artifacts|not found|not set|missing|empty|blank|required property|no such file or directory|cannot find|connection refused|unknownhostexception|network is unreachable|failed to connect|permission denied|access denied|fail|error|invalid|mismatch|password/i

/** 翻译单行日志：命中返回诊断，未命中返回 `null`。locale 默认 zh。 */
export function translateError(line: string, locale: ErrorLocale = 'zh'): ErrorDiagnostic | null {
  if (!line || !PREFILTER_RE.test(line)) return null
  const lower = line.toLowerCase()
  for (const rule of RULES) {
    if (rule.test(lower)) {
      return { id: rule.id, ...(locale === 'en' ? rule.en : rule.zh) }
    }
  }
  return null
}

/** 翻译多行日志：按 id 去重（保留最后一次命中）、最多返回 `max` 条（默认 3）。locale 默认 zh。 */
export function translateErrors(lines: string[], max = 3, locale: ErrorLocale = 'zh'): ErrorDiagnostic[] {
  const seen = new Set<string>()
  const collected: ErrorDiagnostic[] = []
  for (let i = lines.length - 1; i >= 0; i--) {
    const diagnostic = translateError(lines[i], locale)
    if (!diagnostic || seen.has(diagnostic.id)) continue
    seen.add(diagnostic.id)
    collected.push(diagnostic)
    if (max > 0 && collected.length >= max) break
  }
  collected.reverse()
  return collected
}
