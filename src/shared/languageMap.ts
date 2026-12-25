const EXTENSION_TO_LANGUAGE: Record<string, string> = {
  ts: 'typescript',
  tsx: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  json: 'json',
  jsonc: 'json',
  json5: 'json',
  md: 'markdown',
  markdown: 'markdown',
  mdx: 'mdx',
  py: 'python',
  pyi: 'python',
  rb: 'ruby',
  rs: 'rust',
  go: 'go',
  java: 'java',
  kt: 'kotlin',
  kts: 'kotlin',
  swift: 'swift',
  c: 'c',
  h: 'c',
  cc: 'cpp',
  cpp: 'cpp',
  cxx: 'cpp',
  hpp: 'cpp',
  hh: 'cpp',
  cs: 'csharp',
  php: 'php',
  html: 'html',
  htm: 'html',
  vue: 'html',
  svelte: 'html',
  xml: 'xml',
  svg: 'xml',
  plist: 'xml',
  css: 'css',
  scss: 'scss',
  less: 'less',
  yaml: 'yaml',
  yml: 'yaml',
  toml: 'ini',
  ini: 'ini',
  cfg: 'ini',
  conf: 'ini',
  env: 'ini',
  sh: 'shell',
  bash: 'shell',
  zsh: 'shell',
  fish: 'shell',
  ps1: 'powershell',
  bat: 'bat',
  cmd: 'bat',
  sql: 'sql',
  graphql: 'graphql',
  gql: 'graphql',
  proto: 'protobuf',
  tf: 'hcl',
  tfvars: 'hcl',
  hcl: 'hcl',
  lua: 'lua',
  r: 'r',
  dart: 'dart',
  ex: 'elixir',
  exs: 'elixir',
  scala: 'scala',
  clj: 'clojure',
  cljs: 'clojure',
  pl: 'perl',
  sol: 'solidity',
  dockerfile: 'dockerfile',
};

const FILENAME_TO_LANGUAGE: Record<string, string> = {
  dockerfile: 'dockerfile',
  makefile: 'shell',
  gnumakefile: 'shell',
  gemfile: 'ruby',
  rakefile: 'ruby',
  podfile: 'ruby',
  justfile: 'shell',
  '.bashrc': 'shell',
  '.zshrc': 'shell',
  '.gitignore': 'ini',
  '.dockerignore': 'ini',
  '.editorconfig': 'ini',
  '.env': 'ini',
  '.env.example': 'ini',
  '.env.local': 'ini',
};

export function detectMonacoLanguage(filePath: string): string {
  const base = (filePath.split('/').pop() ?? '').toLowerCase();
  if (base in FILENAME_TO_LANGUAGE) {
    return FILENAME_TO_LANGUAGE[base];
  }
  if (base.startsWith('dockerfile.')) {
    return 'dockerfile';
  }
  if (base.startsWith('.env.')) {
    return 'ini';
  }
  const dotIdx = base.lastIndexOf('.');
  if (dotIdx !== -1 && dotIdx < base.length - 1) {
    const ext = base.slice(dotIdx + 1);
    if (ext in EXTENSION_TO_LANGUAGE) {
      return EXTENSION_TO_LANGUAGE[ext];
    }
  }
  return 'plaintext';
}
