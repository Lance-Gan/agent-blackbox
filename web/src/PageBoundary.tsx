import { tr } from './i18n'
import { Component, type ReactNode } from 'react'
import { FileWarning, RefreshCw } from 'lucide-react'
import { hasBearer } from './api'
import { Modal } from './ui'

// A failed route import must not take down the shell or automatically replay
// a mutation. Keep navigation and the authenticated workspace mounted.
export class PageBoundary extends Component<{ children: ReactNode; close?: () => void }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  render() {
    if (!this.state.failed) return this.props.children
    const close = this.props.close
    const recovery = (
      <div className="empty" role="alert">
        <FileWarning size={30} />
        <strong>{tr('This view is unavailable')}</strong>
        <p>{tr('Check your connection or reload the page. Run history still lists submitted tasks.')}</p>
        {hasBearer() && <p>{tr('You will need to re-enter your token after reloading.')}</p>}
        <div className="button-row">
          {close ? (
            <button type="button" className="btn" onClick={close}>
              {tr('Back to workspace')}
            </button>
          ) : (
            <a href="#runs" className="btn">
              {tr('Open run history')}
            </a>
          )}
          <button type="button" className="btn primary" onClick={() => window.location.reload()}>
            <RefreshCw size={15} />
            {tr('Reload page')}
          </button>
        </div>
      </div>
    )
    return close ? (
      <Modal title={tr('Could not open session')} onClose={close}>
        {recovery}
      </Modal>
    ) : (
      <section className="panel">{recovery}</section>
    )
  }
}
