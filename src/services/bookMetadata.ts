import type { BookMetadata } from '../types.ts';

const METADATA_FIELDS = [
  'id', 'title', 'type', 'format', 'cover', 'coverBlob', 'customCoverBlob',
  'hasCover', 'hasCustomCover', 'author', 'path', 'name', 'size', 'pageCount',
  'remote', 'remoteShelf', 'restored', 'collectionId', 'favorite', 'isFavorite',
  'addedAt', 'updatedAt', 'lastReadAt'
] as const satisfies readonly (keyof BookMetadata)[];

export function toBookMetadata(book: BookMetadata): BookMetadata {
  return Object.fromEntries(METADATA_FIELDS.filter(key => key in book).map(key => [key, book[key]])) as BookMetadata;
}
