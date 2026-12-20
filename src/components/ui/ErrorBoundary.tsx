// A render error in one part (broken Markdown, an unknown event type) must not take down the whole app.
import { Component, type ErrorInfo, type ReactNode } from 'react'
import { t } from '../../i18n/index.ts'

type Props = { children: ReactNode; fallback?: (reset: () => void) => ReactNode }

export class ErrorBoundary extends Component<Props, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[ui]', error, info.componentStack)
  }

  reset = () => this.setState({ failed: false })

  render() {
    if (!this.state.failed) return this.props.children
    return (
      this.props.fallback?.(this.reset) ?? (
        <div className="ui-error" role="alert">
          <p>{t('Something went wrong while displaying the page.')}</p>
          <button type="button" className="btn" onClick={() => location.reload()}>
            {t('Reload')}
          </button>
        </div>
      )
    )
  }
}

/** A message that failed to display: the rest of the conversation remains. */
export function MessageFallback() {
  return <div className="msg-error ui-msg-error">{t('This message couldn’t be displayed.')}</div>
}
