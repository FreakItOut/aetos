import { Children, isValidElement, useCallback, useState, type ReactNode } from 'react';
import ReactMarkdown, { defaultUrlTransform, type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeHighlight from 'rehype-highlight';
import 'highlight.js/styles/github-dark.css';
import { Button } from '../components/ui';
import { isAllowedImageSource, isSafeExternalUrl } from './media';
import { remarkMentions } from './mentions';
import { useT } from '../i18n/I18nProvider';

/** Markdown + GFM + Syntax-Highlighting; Code-Blöcke mit Copy-Button. */
export function MessageMarkdown({
  content,
  mentionNames = [],
}: {
  content: string;
  mentionNames?: readonly string[] | undefined;
}): ReactNode {
  return (
    <div className="prose-nexus space-y-2 break-words text-sm leading-relaxed text-nx-text">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMentions(mentionNames)]}
        rehypePlugins={[rehypeHighlight]}
        urlTransform={(url) =>
          url.startsWith('mention:') ? url : defaultUrlTransform(url)
        }
        components={MARKDOWN_COMPONENTS}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}

const MARKDOWN_COMPONENTS: Components = {
  pre({ children }) {
    return <CodeBlock>{children}</CodeBlock>;
  },
  a({ href, children }) {
    if (typeof href === 'string' && href.startsWith('mention:')) {
      return (
        <mark
          data-testid="message-mention"
          className="rounded bg-nx-accent-soft px-0.5 font-medium text-nx-accent"
        >
          {children}
        </mark>
      );
    }
    return (
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className="text-nx-accent underline underline-offset-2 hover:brightness-110"
      >
        {children}
      </a>
    );
  },
  code({ className, children, ...rest }) {
    const isBlock =
      typeof className === 'string' && (className.includes('language-') || className.includes('hljs'));
    if (isBlock) {
      return (
        <code {...rest} className={className}>
          {children}
        </code>
      );
    }
    return (
      <code {...rest} className="rounded bg-nx-surface-3 px-1 py-0.5 font-mono text-[0.85em] text-nx-text">
        {children}
      </code>
    );
  },
  table({ children }) {
    return (
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-xs">{children}</table>
      </div>
    );
  },
  img({ src, alt }) {
    return <MarkdownImage src={src} alt={alt} />;
  },
};

function MarkdownImage({ src, alt }: { src?: unknown; alt?: string | undefined }): ReactNode {
  const t = useT();
  const source = typeof src === 'string' ? src : undefined;
  // Externe Bilder NICHT laden (IP-/Tracking-Leak) — nur Platzhalter + Link.
  if (!isAllowedImageSource(source)) {
    return (
      <span className="my-1 inline-flex items-center gap-1 rounded border border-nx-border bg-nx-surface-2 px-2 py-1 text-xs text-nx-muted">
        🖼️ {alt !== undefined && alt !== '' ? alt : t('markdown.externalImage')}
        {source !== undefined && isSafeExternalUrl(source) ? (
          <>
            {' — '}
            <a
              href={source}
              target="_blank"
              rel="noopener noreferrer"
              className="text-nx-accent underline underline-offset-2 hover:brightness-110"
            >
              {t('markdown.openExternal')}
            </a>
          </>
        ) : null}
      </span>
    );
  }
  return <img src={source} alt={alt ?? ''} loading="lazy" className="my-1 max-w-full rounded-lg" />;
}

function extractText(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(extractText).join('');
  if (isValidElement<{ children?: ReactNode }>(node)) return extractText(node.props.children);
  return '';
}

function CodeBlock({ children }: { children?: ReactNode }): ReactNode {
  const t = useT();
  const [copied, setCopied] = useState(false);

  const codeChild = Children.toArray(children).find(
    (child) => isValidElement(child) && child.type === 'code',
  );
  const codeText = extractText(codeChild ?? children).replace(/\n$/, '');

  const copy = useCallback(async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(codeText);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard kann blockiert sein.
    }
  }, [codeText]);

  return (
    <div className="group relative my-2 overflow-hidden rounded-lg border border-nx-border bg-nx-bg/85">
      <div className="absolute right-2 top-2 z-10 opacity-0 transition group-hover:opacity-100 group-focus-within:opacity-100">
        <Button
          variant="ghost"
          className="px-2 py-1 text-xs"
          onClick={() => void copy()}
          aria-label={t('markdown.copyCode')}
        >
          {copied ? t('common.copied') : t('common.copy')}
        </Button>
      </div>
      <pre className="overflow-x-auto p-3 pr-20 font-mono text-xs leading-relaxed text-nx-text">{children}</pre>
    </div>
  );
}
