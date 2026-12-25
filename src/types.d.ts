declare module '*.css';
declare module 'monaco-editor/features/register.all';
declare module 'monaco-editor/basic-languages/monaco.contribution';
declare module 'monaco-editor/editor/editor.api' {
  export * from 'monaco-editor';
}
declare module '*.html?raw' {
  const html: string;
  export default html;
}
