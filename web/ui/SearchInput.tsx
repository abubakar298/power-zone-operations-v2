/* From Uiverse.io by chethan025 - https://uiverse.io/chethan025/tasty-gecko-98
   MIT License, Copyright (c) chethan025 (Chethan) */
import type {ComponentProps} from 'react';

/** Search box above a list, table or register. Pickers that fill in a form value keep the normal field look. */
export function SearchInput({className='',type='search',...props}:ComponentProps<'input'>){
 return <input {...props} type={type} className={`pz-search ${className}`.trim()}/>;
}
