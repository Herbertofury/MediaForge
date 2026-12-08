use wasm_bindgen::prelude::*;
const MAX_BYTES: usize = 256*1024;
mod dash {
    include!("../../hls-plan/src/dash.rs");

    pub(super) fn browser_json(raw:&[u8])->Result<String>{
        let selected=plan(raw)?;
        fn track(t:&Track)->String{
            use std::fmt::Write;
            // The parser admits only fixed safe ASCII path tokens; no escaping
            // is needed, and paths remain relative to the original manifest.
            let media=t.media.iter().map(|s|format!("\"{s}\"")).collect::<Vec<_>>().join(",");
            let mut layout=String::new();
            for (i,(start,delta,repeat)) in t.layout.iter().enumerate(){
                if i!=0{layout.push(',');}
                write!(layout,"[{start},{delta},{repeat}]").unwrap();
            }
            format!("{{\"init\":\"{}\",\"media\":[{media}],\"scale\":{},\"timeline\":[{layout}]}}",t.init,t.scale)
        }
        let (width,height,fps)=selected.visual();
        Ok(format!("{{\"width\":{width},\"height\":{height},\"fps\":{fps},\"durationMs\":{},\"video\":{},\"audio\":{}}}",
            selected.duration_ms(),track(&selected.video),track(&selected.audio)))
    }
}
#[wasm_bindgen]
pub fn plan_clear_dash(raw: &[u8])->Result<String,JsValue>{
    dash::browser_json(raw).map_err(JsValue::from_str)
}

