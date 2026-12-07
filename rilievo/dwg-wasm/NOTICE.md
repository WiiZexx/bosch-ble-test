# Convertitore DWG

Il modulo WebAssembly include acadrust 0.6.9, distribuito con licenza MPL-2.0. Il [sorgente esatto di acadrust](https://crates.io/api/v1/crates/acadrust/0.6.9/download) è disponibile da crates.io. Le versioni dei sorgenti delle dipendenze sono in `Cargo.lock`.

- `ACADRUST-LICENSE` contiene la licenza MPL-2.0.
- `ACADRUST-THIRD-PARTY-NOTICES.md` contiene le attribuzioni di acadrust, incluso ACadSharp.
- `DEPENDENCY-NOTICES.txt` raccoglie le licenze incluse con le dipendenze di compilazione.

Compilazione con Rust 1.100.1, target `wasm32-unknown-unknown` e wasm-bindgen-cli 0.2.130. Compilare il crate in modalità release con `CARGO_PROFILE_RELEASE_OPT_LEVEL=z` e `CARGO_PROFILE_RELEASE_STRIP=symbols`, poi eseguire `wasm-bindgen --target web --out-name cad-dwg-runtime --no-typescript --keep-lld-exports` sul modulo generato. Rinominare lo script generato in `cad-dwg-runtime.mjs` e comprimere `cad-dwg-runtime_bg.wasm` con gzip.
