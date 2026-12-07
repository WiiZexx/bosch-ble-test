use std::io::Cursor;

use acadrust::{DwgReader, DwgWriter, DxfReader};

const METRES: i16 = 6;

/// Converts locally generated survey DXF and reads the DWG back to reject
/// files that lost entities or the drawing unit.
fn convert(dxf: Vec<u8>) -> Result<Vec<u8>, String> {
    let input = DxfReader::from_reader(Cursor::new(dxf))
        .and_then(|mut reader| reader.read())
        .map_err(|error| format!("Lettura DXF: {error}"))?;
    let entities = input.entities().count();
    if input.header.insertion_units != METRES || entities == 0 {
        return Err("Il DXF deve contenere entità e usare il metro come unità.".into());
    }

    let output = DwgWriter::write_to_vec(&input).map_err(|error| format!("Scrittura DWG: {error}"))?;
    let reloaded = DwgReader::from_stream(Cursor::new(&output))
        .read()
        .map_err(|error| format!("Verifica DWG: {error}"))?;
    if reloaded.header.insertion_units != METRES || reloaded.entities().count() != entities {
        return Err("La verifica del DWG non ha conservato geometria e unità.".into());
    }
    Ok(output)
}

#[cfg(target_arch = "wasm32")]
mod wasm {
    use std::{cell::RefCell, mem};

    #[derive(Default)]
    struct Buffers {
        input: Vec<u8>,
        result: Vec<u8>,
    }

    thread_local! {
        static BUFFERS: RefCell<Buffers> = RefCell::new(Buffers::default());
    }

    // JS fills a Rust-owned input buffer and copies the result from exported
    // linear memory. All allocation ownership stays on this side of the ABI.
    #[unsafe(no_mangle)]
    pub extern "C" fn allocate_input(length: usize) -> *mut u8 {
        BUFFERS.with_borrow_mut(|buffers| {
            buffers.input = Vec::new();
            if length == 0 || buffers.input.try_reserve_exact(length).is_err() {
                return std::ptr::null_mut();
            }
            buffers.input.resize(length, 0);
            buffers.input.as_mut_ptr()
        })
    }

    #[unsafe(no_mangle)]
    pub extern "C" fn convert_input() -> u32 {
        BUFFERS.with_borrow_mut(|buffers| {
            let input = mem::take(&mut buffers.input);
            match super::convert(input) {
                Ok(output) => {
                    buffers.result = output;
                    0
                }
                Err(error) => {
                    buffers.result = error.into_bytes();
                    1
                }
            }
        })
    }

    #[unsafe(no_mangle)]
    pub extern "C" fn result_ptr() -> *const u8 {
        BUFFERS.with_borrow(|buffers| buffers.result.as_ptr())
    }

    #[unsafe(no_mangle)]
    pub extern "C" fn result_len() -> usize {
        BUFFERS.with_borrow(|buffers| buffers.result.len())
    }

    #[unsafe(no_mangle)]
    pub extern "C" fn clear_result() {
        BUFFERS.with_borrow_mut(|buffers| buffers.result = Vec::new());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const DXF: &str = concat!(
        "0\nSECTION\n2\nHEADER\n9\n$ACADVER\n1\nAC1015\n9\n$INSUNITS\n70\n6\n0\nENDSEC\n",
        "0\nSECTION\n2\nENTITIES\n",
        "0\nLINE\n100\nAcDbEntity\n8\n0\n100\nAcDbLine\n10\n0\n20\n0\n30\n0\n11\n3\n21\n0\n31\n0\n",
        "0\nCIRCLE\n100\nAcDbEntity\n8\n0\n100\nAcDbCircle\n10\n0\n20\n0\n30\n0\n40\n0.25\n",
        "0\nENDSEC\n0\nEOF\n"
    );

    #[test]
    fn writes_a_reopenable_binary_drawing() {
        let output = convert(DXF.as_bytes().to_vec()).expect("DXF-to-DWG round trip");
        assert!(output.starts_with(b"AC1015"));
        let doc = DwgReader::from_stream(Cursor::new(output)).read().unwrap();
        assert_eq!(doc.header.insertion_units, METRES);
        assert_eq!(doc.entities().count(), 2);
    }
}
