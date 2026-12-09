import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const contentRoots = ["blog", "dich-vu", "lien-he", "ve-chung-toi", "tuyen-dung", "chinh-sach-bao-mat"];
const PAGE_NAMES = {
  "/blog/": "Blog",
  "/ve-chung-toi/": "Về Webs4V",
  "/chinh-sach-bao-mat/": "Chính sách bảo mật",
};

async function collectHtmlFiles(directory) {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await collectHtmlFiles(target));
    else if (entry.name === "index.html") files.push(target);
  }
  return files;
}

function jsonLdBlocks(html) {
  return [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)];
}

function graphNodes(data) {
  if (Array.isArray(data?.["@graph"])) return data["@graph"];
  return data && typeof data === "object" ? [data] : [];
}

function text(value) {
  return String(value)
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function canonicalUrl(html) {
  return html.match(/<link rel="canonical" href="([^"]+)"/i)?.[1] || null;
}

function pageName(html, url) {
  const preferred = PAGE_NAMES[new URL(url).pathname];
  if (preferred) return preferred;
  const heading = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1];
  if (heading) return text(heading);
  return text(html.match(/<title>([\s\S]*?)<\/title>/i)?.[1] || "Trang").split("|")[0].trim();
}

function breadcrumbFor(url, name) {
  const parsed = new URL(url);
  const parts = parsed.pathname.split("/").filter(Boolean);
  const items = [{ "@type": "ListItem", position: 1, name: "Trang chủ", item: "https://webs4v.vn/" }];
  const parents = {
    blog: ["Blog", "https://webs4v.vn/blog/"],
    "dich-vu": ["Dịch vụ", "https://webs4v.vn/dich-vu/"],
    "tuyen-dung": ["Tuyển dụng", "https://webs4v.vn/tuyen-dung/"],
  };

  if (parts.length > 1 && parents[parts[0]]) {
    const [parentName, parentUrl] = parents[parts[0]];
    items.push({ "@type": "ListItem", position: 2, name: parentName, item: parentUrl });
  }
  items.push({ "@type": "ListItem", position: items.length + 1, name, item: url });
  return { "@type": "BreadcrumbList", "@id": `${url}#breadcrumb`, itemListElement: items };
}

function ensureBreadcrumbSchema(html, breadcrumb, normalizeName = false) {
  for (const block of jsonLdBlocks(html)) {
    let data;
    try {
      data = JSON.parse(block[1]);
    } catch {
      continue;
    }
    const nodes = graphNodes(data);
    const existing = nodes.find((node) => node?.["@type"] === "BreadcrumbList");
    if (existing) {
      if (!normalizeName) return { html, breadcrumb: existing };
      const currentItems = existing.itemListElement || [];
      const proposedItems = breadcrumb.itemListElement || [];
      if (currentItems.length && proposedItems.length) {
        currentItems.at(-1).name = proposedItems.at(-1).name;
        currentItems.at(-1).item = proposedItems.at(-1).item;
      }
      const replacement = `<script type="application/ld+json">${JSON.stringify(data)}</script>`;
      return { html: html.replace(block[0], replacement), breadcrumb: existing };
    }

    if (Array.isArray(data["@graph"])) {
      data["@graph"].push(breadcrumb);
    } else {
      data = { "@context": "https://schema.org", "@graph": [data, breadcrumb] };
    }
    const replacement = `<script type="application/ld+json">${JSON.stringify(data)}</script>`;
    return { html: html.replace(block[0], replacement), breadcrumb };
  }

  const script = `  <script type="application/ld+json">${JSON.stringify({ "@context": "https://schema.org", ...breadcrumb })}</script>\n`;
  return { html: html.replace("</head>", `${script}</head>`), breadcrumb };
}

function ensureDiscoveryMetadata(html) {
  if (!/max-image-preview:large/i.test(html)) {
    const robots = '  <meta name="robots" content="index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1" />\n';
    html = html.replace(/(<meta name="description"[^>]*>\s*)/i, `$1\n${robots}`);
  }
  if (!/rel="describedby"[^>]+\/llms\.txt/i.test(html)) {
    html = html.replace("</head>", '  <link rel="describedby" href="/llms.txt" type="text/plain" />\n</head>');
  }
  return html;
}

function ensureVisibleBreadcrumb(html, breadcrumb) {
  const items = breadcrumb.itemListElement || [];
  const content = items.map((item, index) => {
    const name = escapeHtml(item.name);
    if (index === items.length - 1) return `<span aria-current="page">${name}</span>`;
    return `<a href="${escapeHtml(new URL(item.item).pathname)}">${name}</a><span aria-hidden="true">/</span>`;
  }).join("");
  const nav = `<nav class="site-breadcrumb" aria-label="Breadcrumb">${content}</nav>`;
  if (/class="site-breadcrumb"/.test(html)) {
    return html.replace(/<nav class="site-breadcrumb"[\s\S]*?<\/nav>/, nav);
  }
  return html.replace(/(<main\b[^>]*>)/i, `$1${nav}`);
}

async function main() {
  const files = [path.join(root, "index.html")];
  for (const directory of contentRoots) files.push(...await collectHtmlFiles(path.join(root, directory)));
  let changed = 0;

  for (const file of files) {
    const original = await readFile(file, "utf8");
    let html = ensureDiscoveryMetadata(original);
    const canonical = canonicalUrl(html);

    if (canonical !== "https://webs4v.vn/" && canonical) {
      const normalizedName = PAGE_NAMES[new URL(canonical).pathname];
      const proposed = breadcrumbFor(canonical, pageName(html, canonical));
      const result = ensureBreadcrumbSchema(html, proposed, Boolean(normalizedName));
      html = ensureVisibleBreadcrumb(result.html, result.breadcrumb);
    }

    html = html.replace(/[ \t]+(?=\r?\n)/g, "");
    if (html !== original) {
      await writeFile(file, html, "utf8");
      changed += 1;
    }
  }
  console.log(`Enhanced discovery metadata for ${changed} pages.`);
}

await main();
