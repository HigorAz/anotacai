// The worklet is built as a file of its own and loaded by its address.
declare module '*?worker&url' {
  const url: string;
  export default url;
}
