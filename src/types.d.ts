declare module '*.css';
declare module 'monaco-editor/features/*/register';
declare module 'monaco-editor/languages/definitions/*/register';
declare module 'monaco-editor/editor/editor.api' {
  export * from 'monaco-editor';
}
declare module '*.html?raw' {
  const html: string;
  export default html;
}
declare module '*.ts?raw' {
  const src: string;
  export default src;
}
