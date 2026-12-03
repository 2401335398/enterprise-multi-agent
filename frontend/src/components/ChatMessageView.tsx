import { AlertTriangle, Bot, Check, Copy, RotateCcw, UserRound } from "lucide-react";
import { useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { extractEvidenceSources, linkifyCitations } from "../sources";
import type { ChatMessage } from "../types";
import { RunDetails } from "./RunDetails";
import { SourcesPanel } from "./SourcesPanel";

interface ChatMessageViewProps {
  message: ChatMessage;
  onRetry?: () => void;
}

async function writeClipboard(text: string): Promise<boolean> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to the legacy path.
    }
  }

  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  textarea.select();

  try {
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    textarea.remove();
  }
}

function CopyButton({
  text,
  label,
  className,
}: {
  text: string | (() => string);
  label: string;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    const value = typeof text === "function" ? text() : text;
    if (value && (await writeClipboard(value))) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    }
  }

  return (
    <button
      type="button"
      className={className}
      onClick={() => void copy()}
      aria-label={copied ? "已复制" : label}
      title={copied ? "已复制" : label}
    >
      {copied ? <Check size={14} /> : <Copy size={14} />}
    </button>
  );
}

function CodeBlock({ children }: React.ComponentPropsWithoutRef<"pre">) {
  const ref = useRef<HTMLPreElement>(null);

  return (
    <div className="code-block">
      <CopyButton
        className="code-block__copy"
        text={() => ref.current?.innerText ?? ""}
        label="复制代码"
      />
      <pre ref={ref}>{children}</pre>
    </div>
  );
}

export function ChatMessageView({ message, onRetry }: ChatMessageViewProps) {
  if (message.role === "user") {
    return (
      <article className="message message--user">
        <div className="message__avatar"><UserRound size={17} /></div>
        <div className="message__body"><p>{message.content}</p></div>
      </article>
    );
  }

  if (message.role === "error") {
    return (
      <article className="message message--error" role="alert">
        <div className="message__avatar"><AlertTriangle size={17} /></div>
        <div className="message__body">
          <p>{message.content}</p>
          {onRetry && (
            <button type="button" className="retry-button" onClick={onRetry}>
              <RotateCcw size={14} />
              重试上一条
            </button>
          )}
        </div>
      </article>
    );
  }

  const sources = message.response ? extractEvidenceSources(message.response) : [];
  const markdown = linkifyCitations(message.content, message.id, sources);

  return (
    <article className="message message--assistant">
      <div className="message__avatar"><Bot size={18} /></div>
      <div className="message__body">
        <div className="message__toolbar">
          <CopyButton
            className="message__copy"
            text={message.content}
            label="复制回答"
          />
        </div>
        <div className="markdown-content">
          <ReactMarkdown
            remarkPlugins={[remarkGfm]}
            components={{
              a: ({ href, children }) => (
                <a className={href?.startsWith("#source-") ? "citation-link" : undefined} href={href}>
                  {children}
                </a>
              ),
              pre: CodeBlock,
            }}
          >
            {markdown}
          </ReactMarkdown>
        </div>
        <SourcesPanel messageId={message.id} sources={sources} />
        {message.response && <RunDetails response={message.response} />}
      </div>
    </article>
  );
}
