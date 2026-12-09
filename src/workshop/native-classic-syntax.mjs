import {parse} from '../../vendor/acorn/acorn.mjs';

export function nativeClassicSyntax(text){
  try {parse(text,{ecmaVersion:'latest',sourceType:'script',locations:true});return {ok:true};}
  catch(error){
    if(error instanceof SyntaxError&&Number.isInteger(error.loc?.line)&&Number.isInteger(error.loc?.column))
      return {ok:false,line:error.loc.line,column:error.loc.column+1};
    return {ok:false};
  }
}
