// Android file pickers (WhatsApp, file managers, HEIC camera photos) can hand over a file without its type.
// The server and the screens check the type, so a good photo or PDF was refused. The type is read from the
// file name; the file's content is never changed.
const types: Record<string, string> = {
  pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', heic: 'image/heic', heif: 'image/heif',
  csv: 'text/csv', txt: 'text/plain', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};
export function knownFileType(file: { name: string; type: string }) {
  if (file.type === 'image/jpg') return 'image/jpeg';
  if (file.type && file.type !== 'application/octet-stream') return file.type;
  return types[file.name.split('.').pop()?.toLowerCase() ?? ''] ?? file.type;
}
export function withKnownType(file: File) {
  const type = knownFileType(file);
  return type === file.type ? file : new File([file], file.name, { type, lastModified: file.lastModified });
}
