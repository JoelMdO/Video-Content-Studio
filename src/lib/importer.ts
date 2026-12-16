import { JSDOM, VirtualConsole } from "jsdom";
import { Readability } from "@mozilla/readability";
import type { Article } from "./pipeline";

export async function importArticle(
  url: string,
): Promise<{ article: Article; language: string }> {
  const res = await fetch(url, {
    headers: { "User-Agent": "Mozilla/5.0 (ContentStudio article importer)" },
    redirect: "follow",
  });
  if (!res.ok)
    throw new Error(`Could not fetch the article (HTTP ${res.status}).`);
  const html = await res.text();
  return parseArticleHtml(html, res.url || url);
}

export function parseArticleHtml(
  html: string,
  url: string,
): { article: Article; language: string } {
  const virtualConsole = new VirtualConsole(); // silence CSS parse noise
  const dom = new JSDOM(html, { url, virtualConsole });
  const doc = dom.window.document;
  const htmlLang = doc.documentElement.getAttribute("lang") || "";
  const language =
    /\/es(\/|$)/.test(new URL(url).pathname) || htmlLang.startsWith("es")
      ? "es"
      : "en";

  // // Collect images from the article area before Readability mutates the DOM.
  // const parsed = new Readability(doc, { keepClasses: false }).parse();
  // if (!parsed || !parsed.textContent || parsed.textContent.trim().length < 200) {
  //   throw new Error("Could not find the article text on that page. Paste the text instead.");
  // }

  // Next.js / React streaming puts late content in <div hidden id="S:n"> and a script moves it
  // into place in the browser. No script runs here, so un-hide those chunks for Readability.
  doc.querySelectorAll("[hidden]").forEach((el) => {
    if (/^S:\d+$/.test(el.id) || el.querySelector("article, h1, h2, p"))
      el.removeAttribute("hidden");
  });
  doc.querySelectorAll("template[id^='B:']").forEach((el) => el.remove());

  let parsed = new Readability(doc.cloneNode(true) as Document, {
    keepClasses: false,
  }).parse();
  if (
    !parsed ||
    !parsed.textContent ||
    parsed.textContent.trim().length < 200
  ) {
    // Fallback: the longest <article> or <main> on the page.
    const candidates = Array.from(doc.querySelectorAll("article, main")).sort(
      (a, b) => (b.textContent || "").length - (a.textContent || "").length,
    );
    const best = candidates[0];
    if (!best || (best.textContent || "").trim().length < 200) {
      throw new Error(
        "Could not find the article text on that page. Paste the text instead.",
      );
    }
    best
      .querySelectorAll("script, style, svg, button, nav, footer")
      .forEach((el) => el.remove());
    parsed = {
      title: doc.querySelector("h1")?.textContent || doc.title || "Untitled",
      byline: null,
      dir: null,
      lang: null,
      siteName: null,
      publishedTime: null,
      excerpt: "",
      length: best.textContent!.length,
      content: best.innerHTML,
      textContent: best.textContent || "",
    };
  }

  const contentDom = new JSDOM(parsed.content || "", { url });
  const images = Array.from(contentDom.window.document.querySelectorAll("img"))
    .map((img) => ({
      src: resolveImg(img.getAttribute("src") || "", url),
      alt: img.getAttribute("alt") || "",
    }))
    .filter((i) => i.src && !i.src.startsWith("data:"));

  const text = htmlToText(parsed.content || "") || parsed.textContent || "";

  return {
    language,
    article: {
      title: cleanTitle(parsed.title || doc.title || "Untitled"),
      byline: (parsed.byline || "").trim(),
      excerpt: (parsed.excerpt || "").trim(),
      text,
      images: dedupe(images),
    },
  };
}

function resolveImg(src: string, base: string) {
  try {
    const u = new URL(src, base);
    // Next.js image optimizer URLs: /_next/image?url=<real>&w=..
    if (u.pathname.startsWith("/_next/image") && u.searchParams.get("url")) {
      return new URL(u.searchParams.get("url")!, base).toString();
    }
    return u.toString();
  } catch {
    return "";
  }
}

function dedupe<T extends { src: string }>(items: T[]) {
  const seen = new Set<string>();
  return items.filter((i) =>
    seen.has(i.src) ? false : (seen.add(i.src), true),
  );
}

/** Readable plain text that keeps headings and paragraphs apart. */
function htmlToText(html: string) {
  const dom = new JSDOM(`<body>${html}</body>`);
  const out: string[] = [];
  const walk = (el: Element) => {
    for (const child of Array.from(el.children)) {
      const tag = child.tagName.toLowerCase();
      if (/^h[1-6]$/.test(tag)) out.push(`\n## ${clean(child.textContent)}\n`);
      else if (tag === "p" || tag === "blockquote" || tag === "figcaption") {
        const t = clean(child.textContent);
        if (t) out.push(t + "\n");
      } else if (tag === "li") {
        const t = clean(child.textContent);
        if (t) out.push(`- ${t}`);
      } else if (tag === "table") {
        for (const row of Array.from(child.querySelectorAll("tr"))) {
          out.push(
            Array.from(row.children)
              .map((c) => clean(c.textContent))
              .join(" | "),
          );
        }
        out.push("");
      } else walk(child);
    }
  };
  walk(dom.window.document.body);
  return out
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function clean(s: string | null) {
  return (s || "").replace(/\s+/g, " ").trim();
}

/** "Post title | Site name" -> "Post title" */
function cleanTitle(t: string) {
  const parts = t.split(/\s[|·–—]\s/);
  return (parts.length > 1 ? parts[0] : t).replace(/:\s*$/, "").trim();
}
