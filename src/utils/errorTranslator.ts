/**
 * 把 JReleaser / 子进程日志里的英文报错翻成中文「大白话」诊断卡片。
 *
 * 规则说明：
 * - 匹配大小写不敏感；只匹配下方已证实常见的关键词，不发明不存在的错误。
 * - `translateError(line)` 命中返回第一条诊断，未命中返回 `null`。
 * - `translateErrors(lines)` 汇总多条日志：按标题去重、最多返回 3 条（keepLatest）。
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

type Rule = {
  id: string
  test: (lowerLine: string) => boolean
  diagnostic: Omit<ErrorDiagnostic, 'id'>
}

const RULES: Rule[] = [
  {
    id: 'unauthorized-401',
    test: (l) => l.includes('401') || l.includes('unauthorized') || l.includes('bad credentials'),
    diagnostic: {
      title: 'Token 失效或权限不足（401）',
      detail: 'GitHub 认为这次请求没有合法身份：要么 Token 已过期/被删除，要么这个 Token 没有操作目标仓库的权限。',
      action: '到「密钥管理」重新粘贴一个有效的 GitHub Token 并保存；确认 Token 已勾选目标仓库所需的权限（读写该仓库内容与 Release）。',
    },
  },
  {
    id: 'tag-exists',
    test: (l) => l.includes('tag already exists') || (l.includes('already exists') && l.includes('tag')),
    diagnostic: {
      title: '版本 Tag 已存在',
      detail: '远程仓库里已经有了这个版本号对应的 Tag，Release 创建被拒绝了。',
      action: '换一个新的版本号（在「项目配置」改 version 后重新保存），或先去 GitHub 删除同名 Tag 再重新发布（确认是误发再删，不要删错版本）。',
    },
  },
  {
    id: 'no-artifacts',
    test: (l) => l.includes('no artifacts') || (l.includes('artifact') && l.includes('not found')),
    diagnostic: {
      title: '未找到产物文件',
      detail: '流水线跑到打包/发布阶段时，没有找到要上传的产物文件。常见原因是配置里写的相对路径和项目目录对不上，或者产物还没构建出来。',
      action: '回「项目配置」确认产物文件已通过文件对话框重新添加且路径无误（产物要真实存在于项目目录下），并确认已先完成本地构建再发布。',
    },
  },
  {
    id: 'token-env-missing',
    test: (l) =>
      (l.includes('token') && (l.includes('must not be blank') || l.includes('not set') || l.includes('missing') || l.includes('empty'))) ||
      (l.includes('jreleaser_github_token') && l.includes('blank')),
    diagnostic: {
      title: '缺少 GitHub Token',
      detail: '运行时没有拿到可用的 GitHub Token（未在密钥管理里保存，或钥匙串里读不到），发布类操作无法执行。',
      action: '先到「密钥管理」粘贴并保存 GitHub Token，确认页面显示「已保存」后再回流水线重试。',
    },
  },
  {
    id: 'missing-required',
    test: (l) =>
      l.includes('missing required') ||
      l.includes('required property') ||
      l.includes('must not be blank'),
    diagnostic: {
      title: '配置缺少必填项',
      detail: '配置文件里有必填字段没填（或填了空值），引擎在校验阶段直接停了。日志里通常会写明是哪个字段为空（如 project.copyright、project.java.group.id）。',
      action: '按日志点名的字段回「项目配置」补齐：项目名/版本号/owner/repo 必填；引擎还要求 Java groupId、copyright、authors、license、links.homepage、links.documentation（表单里已有「项目元数据」区）。',
    },
  },
  {
    id: 'env-var-missing',
    test: (l) => l.includes('environment variable') && (l.includes('not set') || l.includes('missing') || l.includes('must not be blank')),
    diagnostic: {
      title: '缺少环境变量',
      detail: '引擎需要某个环境变量但它当前为空（日志里一般会点名变量名，例如 Token、签名相关变量）。',
      action: '按日志点名的变量去补：Token 类变量在「密钥管理」保存即可由后端注入；签名类变量确认已在系统环境中设置，不要把明文值写进 YAML。',
    },
  },
  {
    id: 'command-not-found',
    test: (l) =>
      l.includes('command not found') ||
      l.includes('no such file or directory') && (l.includes('jreleaser') || l.includes('java')) ||
      l.includes('cannot find') && l.includes('binary'),
    diagnostic: {
      title: '命令不存在（找不到可执行文件）',
      detail: '流水线要调用的程序在当前环境里找不到，通常是内置引擎资源缺失，或系统里缺少运行所需的 Java。',
      action: '先点「检测内置引擎」确认版本能读出来；若仍失败，重新拉取内置引擎资源（scripts/download-jreleaser.sh）或检查本机 Java 是否可用。',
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
    diagnostic: {
      title: '网络连接失败',
      detail: '发布时连不上 GitHub 或目标服务器：可能是本机断网、代理/DNS 异常，或目标服务临时不可达。',
      action: '检查本机网络与代理设置后重试；若浏览器能打开 github.com 但这里仍失败，多半是代理只对浏览器生效，需让命令环境也走同一代理。',
    },
  },
  {
    id: 'permission-denied',
    test: (l) => l.includes('permission denied') || l.includes('access denied') || l.includes('403'),
    diagnostic: {
      title: '权限被拒绝（Permission Denied / 403）',
      detail: '操作系统或 GitHub 拒绝了这次操作：本地多半是项目目录不可写，远端多半是 Token 权限不够或仓库保护规则不允许。',
      action: '本地路径：确认所选项目目录可正常读写（不要选系统目录）。远端：检查 Token 是否对目标仓库有写权限，以及仓库分支保护规则是否拦截。',
    },
  },
  {
    id: 'checksum-error',
    test: (l) => l.includes('checksum') && (l.includes('fail') || l.includes('error') || l.includes('invalid') || l.includes('mismatch')),
    diagnostic: {
      title: '校验和（Checksum）计算/校验失败',
      detail: '生成或核对文件校验和时出错：常见是产物文件在计算期间被修改、路径指向了不存在的文件，或算法配置不被支持。',
      action: '确认产物文件已构建完成且不再变动，重新在「项目配置」里添加一次产物路径，然后重新预演（Dry-Run）看是否复现。',
    },
  },
  {
    id: 'sign-error',
    test: (l) => l.includes('sign') && (l.includes('fail') || l.includes('error') || l.includes('invalid') || l.includes('missing') || l.includes('password')),
    diagnostic: {
      title: '签名（Sign）失败',
      detail: '对产物进行签名时失败：常见是签名密钥/口令未配置、密钥文件缺失，或签名工具调用异常。',
      action: '确认签名相关环境变量已设置（不要把口令写进 YAML）；若本轮不需要签名，可先用预演确认其余阶段正常，再逐项排查签名配置。',
    },
  },
]

/** 翻译单行日志：命中返回诊断，未命中返回 `null`。 */
export function translateError(line: string): ErrorDiagnostic | null {
  if (!line || !line.trim()) return null
  const lower = line.toLowerCase()
  for (const rule of RULES) {
    if (rule.test(lower)) {
      return { id: rule.id, ...rule.diagnostic }
    }
  }
  return null
}

/** 翻译多行日志：按 id 去重（保留最后一次命中）、最多返回 `max` 条（默认 3）。 */
export function translateErrors(lines: string[], max = 3): ErrorDiagnostic[] {
  const byId = new Map<string, ErrorDiagnostic>()
  const order: string[] = []
  for (const line of lines) {
    const diagnostic = translateError(line)
    if (!diagnostic) continue
    if (byId.has(diagnostic.id)) {
      order.splice(order.indexOf(diagnostic.id), 1)
    }
    byId.set(diagnostic.id, diagnostic)
    order.push(diagnostic.id)
  }
  const all = order.map((id) => byId.get(id)).filter((d): d is ErrorDiagnostic => Boolean(d))
  return max > 0 ? all.slice(-max) : all
}
