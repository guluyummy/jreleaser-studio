import { useEffect, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { Activity, Trash2 } from 'lucide-react'
import { useI18n } from '../i18n'
import { errMsg } from '../utils/appHelpers'

type VerifyResult = {
  status: 'ok' | 'invalid' | 'forbidden' | 'rate_limited' | 'network' | 'no_token' | 'http' | string
  login?: string | null
  repoScope?: 'yes' | 'no' | 'unknown' | null
  httpCode?: number | null
}

export function KeysPage() {
  const { t } = useI18n()
  const [token, setToken] = useState('')
  const [savedMasked, setSavedMasked] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  // 测活与保存/删除分离：verifying 时只禁测试+保存+删除，不复用 busy 把状态搞混。
  const [verifying, setVerifying] = useState(false)
  const [verifyResult, setVerifyResult] = useState<VerifyResult | null>(null)
  const [verifyHint, setVerifyHint] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const value = await invoke<string | null>('get_secret')
        if (!cancelled) setSavedMasked(value)
      } catch (e) {
        if (!cancelled) setError(`${t.keys.errorPrefix}${errMsg(e)}`)
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => { cancelled = true }
  }, [t])

  async function onSave() {
    const value = token.trim()
    if (!value) {
      setError(t.keys.emptyTokenError)
      return
    }
    setBusy(true)
    setError('')
    try {
      const masked = await invoke<string>('save_secret', { token: value })
      setSavedMasked(masked)
      setToken('')
      // 保存后测试结果清空，避免拿旧 Token 的测活结论误导当前凭据。
      setVerifyResult(null)
      setVerifyHint('')
    } catch (e) {
      setError(`${t.keys.errorPrefix}${errMsg(e)}`)
    } finally {
      setBusy(false)
    }
  }

  async function onTestConnection() {
    // 未保存 Token 时测试按钮可点，但只给友好提示、不白屏、不调后端。
    if (!savedMasked) {
      setVerifyResult(null)
      setVerifyHint(t.keys.testNeedSaved)
      setError('')
      return
    }
    setVerifying(true)
    setVerifyHint('')
    setError('')
    try {
      const result = await invoke<VerifyResult>('verify_github_token')
      setVerifyResult(result)
      setVerifyHint('')
    } catch {
      // 后端含糊细节不外泄，只显示本地化通用文案。
      setVerifyResult(null)
      setVerifyHint(t.keys.testFailed)
    } finally {
      setVerifying(false)
    }
  }

  function verifyFailureText(result: VerifyResult): string {
    switch (result.status) {
      case 'invalid':
        return t.keys.testInvalid
      case 'forbidden':
        return t.keys.testForbidden
      case 'rate_limited':
        return t.keys.testRateLimited
      case 'network':
        return t.keys.testNetwork
      case 'no_token':
        return t.keys.testNoToken
      case 'http':
        return t.keys.testHttpError(String(result.httpCode ?? t.common.unknown))
      default:
        return t.keys.testFailed
    }
  }

  async function onDelete() {
    setBusy(true)
    setError('')
    try {
      await invoke('delete_secret')
      setSavedMasked(null)
      setToken('')
      setVerifyResult(null)
      setVerifyHint('')
    } catch (e) {
      setError(`${t.keys.errorPrefix}${errMsg(e)}`)
    } finally {
      setBusy(false)
    }
  }

  const statusText = loading
    ? t.keys.statusLoading
    : savedMasked
      ? t.keys.statusSaved(savedMasked)
      : t.keys.statusNotSaved

  return (
    <div className="panel">
      <h3>{t.keys.title}</h3>
      <p className="panel-desc">{t.keys.description}</p>
      <form
        className="token-form"
        onSubmit={(e) => { e.preventDefault(); void onSave() }}
      >
        <div className="field">
          <label htmlFor="github-token">{t.keys.tokenLabel}</label>
          <input
            id="github-token"
            type="password"
            className="token-input tone-focus"
            placeholder={t.keys.tokenPlaceholder}
            value={token}
            autoComplete="off"
            onChange={(e) => setToken(e.target.value)}
          />
        </div>
        <div className="form-actions">
          <button type="submit" className="btn btn-primary tone-focus" disabled={busy || verifying || loading}>
            {busy ? t.keys.saving : t.keys.save}
          </button>
          <button type="button" className="btn btn-ghost tone-focus" disabled={busy || verifying || loading} onClick={() => void onTestConnection()}>
            <Activity size={14} strokeWidth={1.7} /> {verifying ? t.keys.testing : t.keys.testConnection}
          </button>
          <button type="button" className="btn btn-ghost tone-focus" disabled={busy || verifying || loading || !savedMasked} onClick={() => void onDelete()}>
            <Trash2 size={14} strokeWidth={1.7} /> {t.keys.delete}
          </button>
        </div>
      </form>
      <p className="status-line" role="status" aria-live="polite">
        <span className={savedMasked ? 'status-dot status-dot-ok' : 'status-dot'} />
        {statusText}
      </p>
      {verifyHint && <p className="status-line verify-result" role="status" aria-live="polite">{verifyHint}</p>}
      {verifyResult?.status === 'ok' && verifyResult.login && (
        <p className="status-line verify-result" role="status" aria-live="polite">
          <span className="status-dot status-dot-ok" />
          {t.keys.connected(verifyResult.login)}
          {' · '}
          {verifyResult.repoScope === 'yes'
            ? t.keys.repoYes
            : verifyResult.repoScope === 'no'
              ? t.keys.repoNo
              : t.keys.repoUnknown}
        </p>
      )}
      {verifyResult && verifyResult.status !== 'ok' && (
        <p className="status-line verify-result" role="alert">
          <span className="status-dot status-dot-fail" />
          {verifyFailureText(verifyResult)}
        </p>
      )}
      {error && <p className="error-text" role="alert">{error}</p>}
      <p className="hint">{t.keys.hint}</p>
    </div>
  )
}
