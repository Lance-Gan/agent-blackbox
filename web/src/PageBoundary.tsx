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
        <strong>此视图暂时无法显示</strong>
        <p>请检查连接，或重新加载最新版本。已提交的任务仍可在运行记录中查看。</p>
        {hasBearer() && <p>重新加载后需要再次输入访问令牌。</p>}
        <div className="button-row">
          {close ? (
            <button type="button" className="btn" onClick={close}>
              返回工作台
            </button>
          ) : (
            <a href="#runs" className="btn">
              查看运行记录
            </a>
          )}
          <button type="button" className="btn primary" onClick={() => window.location.reload()}>
            <RefreshCw size={15} />
            重新加载页面
          </button>
        </div>
      </div>
    )
    return close ? (
      <Modal title="打开会话失败" onClose={close}>
        {recovery}
      </Modal>
    ) : (
      <section className="panel">{recovery}</section>
    )
  }
}
