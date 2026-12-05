// Ambient types for the Emscripten glue built by wasm/build.sh (copied to wasm/dist/).
declare module '*/wd-st.js' { const create: import('./engine').WdFactory; export default create; }
declare module '*/wd-mt.js' { const create: import('./engine').WdFactory; export default create; }
