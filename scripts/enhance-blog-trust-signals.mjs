import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const blogRoot = path.join(projectRoot, "blog");

const AUTHOR_PROFILES = {
  "Phương Hiển IT": {
    type: "Person",
    url: "https://phuonghienit.io.vn/",
  },
  Webs4V: {
    type: "Organization",
    url: "https://webs4v.vn/ve-chung-toi/",
  },
};

const SOURCES = {
  ads: [
    ["Đo lường lượt chuyển đổi trong Google Ads", "https://support.google.com/google-ads/answer/1722022?hl=vi"],
    ["Các phương pháp hay nhất của Google Ads", "https://support.google.com/google-ads/topic/10287124?hl=vi"],
  ],
  local: [
    ["Cách Google xác định thứ hạng kết quả địa phương", "https://support.google.com/business/answer/7091?hl=vi"],
    ["Tài liệu SEO cơ bản của Google Search Central", "https://developers.google.com/search/docs/fundamentals/seo-starter-guide?hl=vi"],
  ],
  seo: [
    ["Tạo nội dung hữu ích, đáng tin cậy và ưu tiên con người", "https://developers.google.com/search/docs/fundamentals/creating-helpful-content?hl=vi"],
    ["Tài liệu SEO cơ bản của Google Search Central", "https://developers.google.com/search/docs/fundamentals/seo-starter-guide?hl=vi"],
  ],
  web: [
    ["Tài liệu SEO cơ bản của Google Search Central", "https://developers.google.com/search/docs/fundamentals/seo-starter-guide?hl=vi"],
    ["Tiêu chuẩn khả năng tiếp cận nội dung web WCAG", "https://www.w3.org/TR/WCAG22/"],
  ],
};

function sourceGroup(slug) {
  if (slug.includes("google-ads") || slug.includes("chay-ads")) return SOURCES.ads;
  if (slug.includes("google-maps") || slug.includes("thu-duc") || slug.includes("hoc-mon") || slug.includes("vung-ven")) return SOURCES.local;
  if (slug.includes("seo")) return SOURCES.seo;
  return SOURCES.web;
}

function formatDate(isoDate) {
  const [year, month, day] = isoDate.split("-");
  return `${day}.${month}.${year}`;
}

function findArticleGraph(html) {
  const scriptPattern = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/g;
  for (const match of html.matchAll(scriptPattern)) {
    try {
      const data = JSON.parse(match[1]);
      const nodes = Array.isArray(data["@graph"]) ? data["@graph"] : [data];
      const article = nodes.find((node) => ["Article", "BlogPosting", "NewsArticle"].includes(node?.["@type"]));
      if (article) return { data, nodes, article, raw: match[0] };
    } catch {
      // Leave unrelated or hand-formatted JSON-LD blocks untouched.
    }
  }
  return null;
}

function normalizeAuthor(graph, slug) {
  const { article, nodes } = graph;
  let authorName = "Webs4V";

  if (article.author?.name) authorName = article.author.name;
  if (article.author?.["@id"]) {
    const authorNode = nodes.find((node) => node?.["@id"] === article.author["@id"]);
    if (authorNode?.name) authorName = authorNode.name;
  }

  const profile = AUTHOR_PROFILES[authorName] || AUTHOR_PROFILES.Webs4V;
  const authorId = `https://webs4v.vn/blog/${slug}/#author`;
  let authorNode = nodes.find((node) => node?.["@id"] === authorId);

  if (!authorNode) {
    authorNode = { "@type": profile.type, "@id": authorId, name: authorName, url: profile.url };
    nodes.splice(Math.max(nodes.indexOf(article) + 1, 1), 0, authorNode);
  } else {
    authorNode["@type"] = profile.type;
    authorNode.name = authorName;
    authorNode.url = profile.url;
  }

  article.author = { "@id": authorId };
  return { name: authorName, ...profile };
}

function addHeadMetadata(html, article) {
  const metadata = [
    '<meta name="robots" content="index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1" />',
    `<meta property="article:published_time" content="${article.datePublished}" />`,
    `<meta property="article:modified_time" content="${article.dateModified}" />`,
  ].join("\n  ");

  if (!/<meta[^>]+name="robots"/i.test(html)) {
    html = html.replace(/(<meta name="description"[^>]*\/>)/, `$1\n  ${metadata}`);
  }
  return html;
}

function addVisibleByline(html, article, author) {
  const metaPattern = /<div class="article-meta">([\s\S]*?)<\/div>/;
  const match = html.match(metaPattern);
  if (!match) return html;

  let contents = match[1];
  if (!/Cập nhật\s*<time/i.test(contents)) {
    contents += `<span>·</span><span>Cập nhật <time datetime="${article.dateModified}">${formatDate(article.dateModified)}</time></span>`;
  }
  if (!/rel="author/i.test(contents)) {
    const external = author.url.startsWith("https://webs4v.vn/") ? "" : ' target="_blank"';
    const rel = external ? "author noopener noreferrer" : "author";
    contents += `<span>·</span><span>Tác giả <a href="${author.url}"${external} rel="${rel}">${author.name}</a></span>`;
  }

  return html.replace(metaPattern, `<div class="article-meta">${contents}</div>`);
}

function addSources(html, slug) {
  if (/class="article-note article-sources"/.test(html)) return html;
  const links = sourceGroup(slug)
    .map(([label, url]) => `<li><a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a></li>`)
    .join("");
  const section = `\n    <section class="article-note article-sources" aria-labelledby="sources-${slug}"><h2 id="sources-${slug}">Nguồn tham khảo</h2><p>Nội dung được biên tập và đối chiếu với các tài liệu chính thức sau:</p><ul>${links}</ul></section>\n`;

  const relatedIndex = html.indexOf('<section class="article-related">');
  if (relatedIndex !== -1) return `${html.slice(0, relatedIndex).trimEnd()}${section}  ${html.slice(relatedIndex)}`;

  const articleEnd = html.lastIndexOf("</article>");
  if (articleEnd !== -1) return `${html.slice(0, articleEnd).trimEnd()}${section}${html.slice(articleEnd)}`;
  return html;
}

async function main() {
  const entries = await readdir(blogRoot, { withFileTypes: true });
  let updated = 0;

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const file = path.join(blogRoot, entry.name, "index.html");
    let html;
    try {
      html = await readFile(file, "utf8");
    } catch {
      continue;
    }

    const graph = findArticleGraph(html);
    if (!graph?.article?.datePublished || !graph.article.dateModified) continue;
    const author = normalizeAuthor(graph, entry.name);
    const serialized = `<script type="application/ld+json">${JSON.stringify(graph.data)}</script>`;
    let next = html.replace(graph.raw, serialized);
    next = addHeadMetadata(next, graph.article);
    next = addVisibleByline(next, graph.article, author);
    next = addSources(next, entry.name);
    next = next.replace(/[ \t]+(?=\r?\n)/g, "");

    if (next !== html) {
      await writeFile(file, next, "utf8");
      updated += 1;
    }
  }

  console.log(`Enhanced ${updated} blog articles.`);
}

await main();
