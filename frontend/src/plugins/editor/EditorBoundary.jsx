import { t } from "../../shared/i18n.js";
import { Component, createRef, Suspense } from "react";
import { editorForAttempt } from "./loadEditor.js";

export default class EditorBoundary extends Component {
  getEditor = this.props.loadEditor ?? editorForAttempt;
  state = { failed: false, Editor: this.getEditor() };
  recovery = this.props.draft?.recovery ?? createRef();

  static getDerivedStateFromError() {
    return { failed: true };
  }

  // CodeMirror also reports errors from extensions outside React's render cycle.
  onEditorError = (error) => {
    console.error("CodeMirror", error);
    this.setState({ failed: true });
  };

  render() {
    const { Editor, failed } = this.state;
    const { cancel } = this.props;
    if (failed) {
      return (
        <section className="editor-failure" role="alert">
          <strong>{t("Could not open the editor")}</strong>
          {!this.props.loadEditor && <p>{t("Try again or return to the plain message.")}</p>}
          <div className="button-row">
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => this.setState({ failed: false, Editor: this.getEditor() })}
            >
              {t("Retry")}
            </button>
            <button type="button" className="btn btn-sm btn-outline" onClick={cancel}>
              {this.props.loadEditor ? t("Back to library") : t("Return to text")}
            </button>
          </div>
        </section>
      );
    }
    return (
      <Suspense
        fallback={
          <div className="chat-status" role="status">
            {t("Opening editor…")}
          </div>
        }
      >
        <Editor {...this.props} recovery={this.recovery} onEditorError={this.onEditorError} />
      </Suspense>
    );
  }
}
