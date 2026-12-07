import initialize from './cad-dwg-runtime.mjs';

export async function loadDwgConverter() {
  const response = await fetch(new URL('./cad-dwg-runtime_bg.wasm.gz', import.meta.url));
  if (!response.ok) throw new Error('Convertitore DWG non disponibile. Riapri la PWA online e riprova.');
  const stream = response.body.pipeThrough(new DecompressionStream('gzip'));
  const engine = await initialize({ module_or_path: await new Response(stream).arrayBuffer() });
  const decoder = new TextDecoder();
  return input => {
    const pointer = engine.allocate_input(input.byteLength);
    if (!pointer) throw new Error('Memoria insufficiente per esportare il DWG.');
    try {
      new Uint8Array(engine.memory.buffer, pointer, input.byteLength).set(input);
      const code = engine.convert_input();
      const bytes = new Uint8Array(engine.memory.buffer, engine.result_ptr(), engine.result_len()).slice();
      if (code !== 0) throw new Error('DWG: ' + (decoder.decode(bytes) || 'conversione non riuscita.'));
      return bytes;
    } finally {
      engine.clear_result();
    }
  };
}
