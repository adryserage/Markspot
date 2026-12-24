// esbuild loads .css files as text (loader "text" in build.mjs).
declare module "*.css" {
  const text: string;
  export default text;
}
