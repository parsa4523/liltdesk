import { code } from "@streamdown/code";
import { createMathPlugin } from "@streamdown/math";
import { BookOpen, Play } from "lucide-react";
import type { ComponentPropsWithoutRef, ReactNode } from "react";
import { useMemo } from "react";
import type {
  Components,
  ExtraProps,
  PluginConfig,
  UrlTransform,
} from "streamdown";
import { defaultUrlTransform, Streamdown } from "streamdown";

import { cn } from "../../lib/cn";
import { useTtsStore } from "../../store/tts-store";
import { useWorkspaceStore } from "../../store/workspace-store";

export interface MarkdownRendererProps {
  content: string;
  isStreaming?: boolean;
  className?: string;
}

interface ParsedPdfCitation {
  pageNumber: number;
  sentenceId?: string;
}

const PDF_CITATION_HREF_REGEX =
  /^pdf:\/\/doc\/page\/(?<page>\d+)(?:\?(?<query>[^#]*))?$/iu;
const CODE_SEGMENT_SPLIT_REGEX = /(?<code>```[\s\S]*?```|`[^`\n]+`)/gu;
const PLAIN_PAGE_CITATION_REGEX =
  /\[(?:p\.?\s*(?<page>\d+)(?:\s*[·•,:-]\s*(?<detail>[^\]]+))?)\](?!\()/giu;

const STREAMDOWN_PLUGINS: PluginConfig = {
  code,
  math: createMathPlugin({
    singleDollarTextMath: true,
  }),
};

const STREAMDOWN_LINK_SAFETY = {
  enabled: false,
};

const customUrlTransform: UrlTransform = (url, key, node) => {
  if (url.toLowerCase().startsWith("pdf://")) {
    return url;
  }
  return defaultUrlTransform(url, key, node);
};

export const parsePdfCitationHref = (
  href: string | undefined
): ParsedPdfCitation | null => {
  if (!href) {
    return null;
  }
  const match = PDF_CITATION_HREF_REGEX.exec(href.trim());
  if (!match?.groups) {
    return null;
  }
  const pageNumber = Math.trunc(Number(match.groups.page ?? ""));
  if (!Number.isFinite(pageNumber) || pageNumber < 1) {
    return null;
  }
  const queryString = match.groups.query;
  let sentenceId: string | undefined;
  if (queryString) {
    const params = new URLSearchParams(queryString);
    const rawSentence = params.get("sentence")?.trim();
    if (rawSentence) {
      sentenceId = rawSentence;
    }
  }
  return { pageNumber, sentenceId };
};

/**
 * Rewrites standalone plain-text page citations like `[p. 14]` or `[p. 14 · §3.2]`
 * into clickable `pdf://doc/page/14` links without touching fenced or inline code.
 */
export const preprocessPlainPageCitations = (markdown: string): string => {
  if (!markdown.includes("[")) {
    return markdown;
  }
  const segments = markdown.split(CODE_SEGMENT_SPLIT_REGEX);
  const transformed: string[] = [];

  for (const segment of segments) {
    if (segment.startsWith("`")) {
      transformed.push(segment);
      continue;
    }
    transformed.push(
      segment.replaceAll(
        PLAIN_PAGE_CITATION_REGEX,
        (_full, pageStr: string, detail?: string) => {
          const suffix = detail?.trim() ? ` · ${detail.trim()}` : "";
          return `[p. ${pageStr}${suffix}](pdf://doc/page/${pageStr})`;
        }
      )
    );
  }

  return transformed.join("");
};

const findFirstSentenceIdOnPage = (pageNumber: number): string | undefined => {
  const doc = useWorkspaceStore.getState().document;
  if (!doc) {
    return undefined;
  }
  const match = doc.sentences.find(
    (sentence) => sentence.pageNumber === pageNumber
  );
  return match?.id;
};

interface CitationBadgeProps {
  citation: ParsedPdfCitation;
  children: ReactNode;
}

const CitationBadge = ({ citation, children }: CitationBadgeProps) => {
  const handleJump = (): void => {
    useWorkspaceStore
      .getState()
      .navigateToLocation(citation.pageNumber, citation.sentenceId, true);
  };

  const handleReadFromHere = (): void => {
    const targetSentenceId =
      citation.sentenceId ?? findFirstSentenceIdOnPage(citation.pageNumber);
    useWorkspaceStore
      .getState()
      .navigateToLocation(citation.pageNumber, targetSentenceId, true);
    void useTtsStore.getState().playFromSentence(targetSentenceId);
  };

  return (
    <span className="mx-0.5 inline-flex items-center overflow-hidden rounded-full border border-sky-500/40 bg-sky-500/15 align-baseline text-[11px] leading-tight text-sky-200">
      <button
        className="inline-flex items-center gap-1 px-1.5 py-0.5 font-medium transition-colors hover:bg-sky-500/25 hover:text-sky-100"
        onClick={handleJump}
        title={`Jump to page ${citation.pageNumber}${citation.sentenceId ? ` (${citation.sentenceId})` : ""}`}
        type="button"
      >
        <BookOpen className="h-2.5 w-2.5 shrink-0 text-sky-300" />
        <span>{children ?? `p. ${citation.pageNumber}`}</span>
      </button>
      <button
        aria-label={`Read from page ${citation.pageNumber}`}
        className="inline-flex items-center border-l border-sky-500/30 px-1 py-0.5 text-sky-300 transition-colors hover:bg-sky-500/30 hover:text-white"
        onClick={handleReadFromHere}
        title="Read from here"
        type="button"
      >
        <Play className="h-2.5 w-2.5 fill-current" />
      </button>
    </span>
  );
};

type MarkdownAnchorProps = ComponentPropsWithoutRef<"a"> & ExtraProps;

const MarkdownAnchor = ({
  href,
  children,
  node: _node,
  ...rest
}: MarkdownAnchorProps) => {
  const citation = parsePdfCitationHref(href);
  if (citation) {
    return <CitationBadge citation={citation}>{children}</CitationBadge>;
  }

  return (
    <a
      className="text-sky-400 underline decoration-sky-500/40 underline-offset-2 transition-colors hover:text-sky-300"
      href={href}
      rel="noopener noreferrer"
      target="_blank"
      {...rest}
    >
      {children}
    </a>
  );
};

const STREAMDOWN_COMPONENTS: Components = {
  a: MarkdownAnchor,
};

export const MarkdownRenderer = ({
  content,
  isStreaming = false,
  className,
}: MarkdownRendererProps) => {
  const processedContent = useMemo(
    () => preprocessPlainPageCitations(content),
    [content]
  );

  return (
    <div
      className={cn(
        "prose prose-invert prose-sm max-w-none text-[13px] leading-relaxed break-words text-zinc-100",
        "[&_li]:my-0.5 [&_ol]:my-1.5 [&_p]:my-1.5 [&_ul]:my-1.5",
        "[&_h1]:mt-3 [&_h1]:mb-1.5 [&_h1]:text-base [&_h1]:font-semibold",
        "[&_h2]:mt-2.5 [&_h2]:mb-1 [&_h2]:text-sm [&_h2]:font-semibold",
        "[&_h3]:mt-2 [&_h3]:mb-1 [&_h3]:text-xs [&_h3]:font-semibold",
        "[&_code]:rounded [&_code]:bg-zinc-800/90 [&_code]:px-1 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-[12px]",
        "[&_pre]:my-2 [&_pre]:overflow-x-auto [&_pre]:rounded-lg [&_pre]:border [&_pre]:border-zinc-800 [&_pre]:bg-zinc-950 [&_pre_code]:bg-transparent [&_pre_code]:p-0",
        "[&_blockquote]:my-2 [&_blockquote]:border-l-2 [&_blockquote]:border-sky-500/50 [&_blockquote]:pl-3 [&_blockquote]:text-zinc-300",
        "[&_.katex-display]:my-2 [&_.katex-display]:overflow-x-auto [&_.katex-display]:py-1",
        className
      )}
    >
      <Streamdown
        components={STREAMDOWN_COMPONENTS}
        isAnimating={isStreaming}
        linkSafety={STREAMDOWN_LINK_SAFETY}
        mode={isStreaming ? "streaming" : "static"}
        plugins={STREAMDOWN_PLUGINS}
        urlTransform={customUrlTransform}
      >
        {processedContent}
      </Streamdown>
    </div>
  );
};
