// Hides a comment that tells people to run a command from the internet or to download a program: strangers answer bug
// reports with such a "fix", and it is malware. .github/workflows/comment-guard.yml runs this on every comment of someone
// without a commit in the repository.
//   GITHUB_EVENT_PATH=event.json GH_TOKEN=... node scripts/comment-guard.mjs
import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";

const SHELL = "(?:(?:ba|da|z|k|fi|pw)?sh|powershell|cmd)";
// A rule matches when all its patterns do. Distances have a limit, so the longest comment cannot keep a pattern busy.
const COMMANDS = {
  "a download run on the spot": [
    // FromBase64String: the address is in the encoded text.
    /\b(?:irm|iwr|curl|wget|Invoke-(?:RestMethod|WebRequest)|DownloadString|FromBase64String)\b/i,
    // iex at work, not in a sentence: "iex (Invoke-Expression)" explains the name, and IEX is a stock exchange too.
    /\|\s*(?:[&.]\s*)?["'(]*(?:iex|Invoke-Expression)\b|\[scriptblock\]::Create\b|\b(?:iex|Invoke-Expression)(?:["')]*\s*[($&{](?!iex|Invoke-Exp)|\s+(?:["']|-\w))/i,
  ],
  "curl or wget into a shell": [
    new RegExp(
      String.raw`\b(?:curl|wget)\b.{0,999}(?:\||&&)\s*(?:sudo\s+)?(?:/[\w/]*/)?${SHELL}\b|\b(?:${SHELL}|eval|source)\b.{0,999}[$<]\(\s*(?:curl|wget)\b`,
      "i",
    ),
  ],
  // PowerShell takes any beginning of a parameter's name, a slash or a long dash before it, and 1 for Hidden.
  "PowerShell with an encoded command or a hidden window": [
    /^(?=.*\b(?:powershell|pwsh)\b).*\s[-/\u2013-\u2015](?:e(?:c|n|nc|nco|ncod|ncode\w*)?[\s:]+["']?[a-z\d+/=]{20}|w(?:i\w*)?[\s:]+["']?(?:h\w*|1)\b)/im,
  ],
  "a decoded text into a shell": [
    new RegExp(
      String.raw`\bbase64\s+--?(?:i?di?|decode)\b.{0,999}\|\s*(?:sudo\s+)?(?:/[\w/]*/)?${SHELL}\b|\b(?:${SHELL}|eval|source)\b.{0,999}\bbase64\s+--?(?:i?di?|decode)\b`,
      "i",
    ),
  ],
  "a download made executable": [
    /\b(?:curl|wget)\b.{0,999}(?:&&|;|\n)[\s$]*(?:sudo\s+)?chmod\s+(?:[ugoa]*[+=]\w*x|(?=[0-7]{0,3}[1357])[0-7]{3,4}\b)/i,
  ],
  // With an address or a script to run: people name it, and bitsadmin, when they ask what a process is.
  "mshta": [/\bmshta(?:\.exe)?["')]*[ \t]+(?:-a\w*\s+)?["']?(?:(?:https?|javascript|vbscript|about):|\\|[$%]\w|[\w-]+(?:\.[\w-]+)+\/)/i],
  "certutil as a downloader": [/\bcertutil\b.{0,999}[-/]urlcache\b/i],
  "bitsadmin as a downloader": [/\bbitsadmin\b.{0,999}\/(?:transfer|addfile)\b/i],
};

// Each address on its own, also when it follows another without a space, and what is written as one: it can have Crest's in its path.
const LINKS = [/(?:https?:\/\/|www\.)(?:(?!https?:\/\/|(?<![\w./-])www\.)[^\s<>"])+/gi, /(?:https?:\/\/|www\.)[^\s<>"]+/gi];
// Without ps1 and sh: a link to one is usually to code to read.
const PROGRAM = /\.(?:exe|msix?|msixbundle|appx|appxbundle|appinstaller|scr|bat|cmd|vbs|hta|jar|cab|lnk|dmg|pkg|iso|img|vhdx?|zip|rar|7z|t?gz|t?xz|t?bz2|t?zst|tar)(?![a-z\d-]|\.\w)/i;
const RELEASES = /^github\.com\/andrealo20\/crest\/releases(?![\w.-]|%[0-7])/i;

// Parsed, because "releases/../../../" would walk out of Crest's releases.
function isForeignProgram(link) {
  const url = URL.parse(/^www/i.test(link) ? `http://${link}` : link);
  if (!url || RELEASES.test(url.host + url.pathname)) return false;
  return PROGRAM.test(url.pathname.replace(/%([\da-f]{2})/gi, (_, code) => String.fromCharCode(`0x${code}`)));
}

// The comment as people copy it: a tag, an entity, an escape or a pair of quotes can split a command's letters, and a
// command can go on in the next line. The text with its tags stays in front, because a link can sit in one, and no rule
// reads on from its end across the \0.
const asCopied = (comment) =>
  `${comment}\n\0\n${comment.replace(/<[^<>]*>/g, "")}`
    .replace(/&#(x[\da-f]+|\d+);/gi, (_, code) => String.fromCharCode(`0${code}`))
    .replace(/[`^\\]\r?\n/g, " ")
    // Markdown shows an escaped sign without its backslash.
    .replace(/\\([!-/:-@[-`{-~])/g, "$1")
    .replace(/[`^*]|["']\s*\+\s*["']|''|""/g, "");

/** Why a comment should be hidden, or undefined. */
export function reasonToHide(comment) {
  const text = asCopied(comment);
  if (LINKS.some((links) => (text.match(links) ?? []).some(isForeignProgram))) return "a link to a program or an archive";
  return Object.keys(COMMANDS).find((reason) => COMMANDS[reason].every((pattern) => pattern.test(text)));
}

// The real path, or a run through a linked folder would pass for an import and do nothing.
if (realpathSync(process.argv[1]) === import.meta.filename) {
  const { comment } = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
  const reason = reasonToHide(comment.body);
  // The log is public: it names the rule and never repeats the comment.
  console.log(`${comment.html_url}: ${reason ?? "nothing found"}`);
  if (reason) {
    const hide = "mutation($id: ID!) { minimizeComment(input: { subjectId: $id, classifier: SPAM }) { minimizedComment { isMinimized } } }";
    execFileSync("gh", ["api", "graphql", "-f", `query=${hide}`, "-f", `id=${comment.node_id}`], { stdio: "inherit" });
  }
}
