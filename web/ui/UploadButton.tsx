/* From Uiverse.io by elijahgummer - https://uiverse.io/elijahgummer/purple-sloth-17
   MIT License, Copyright (c) elijahgummer (Elijah W Gummer) */
import type {ComponentProps} from 'react';
import {Button} from './Button.js';

/** Opens a document upload: the file picker inside FileUpload, or the button that leads to an upload form.
 *  One per upload area; the button that then sends the chosen file keeps the normal Button look. */
export function UploadButton({children,className='',...props}:Omit<ComponentProps<typeof Button>,'variant'>){
 return <Button {...props} className={`pz-upload ${className}`}>
  <svg className="pz-upload__icon" aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M19.35 10.04C18.67 6.59 15.64 4 12 4 9.11 4 6.6 5.64 5.35 8.04 2.34 8.36 0 10.91 0 14c0 3.31 2.69 6 6 6h13c2.76 0 5-2.24 5-5 0-2.64-2.05-4.78-4.65-4.96zM14 13v4h-4v-4H7l4.65-4.65c.2-.2.51-.2.71 0L17 13h-3z"/></svg>
  <span>{children}</span>
 </Button>;
}
