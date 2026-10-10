/** Public SDK v1. Runtime is provided by ABS; no npm dependency is needed. */
export type RuntimeKind = 'in-process' | 'process' | 'container'
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json }
export type Disposer = () => Promise<void>
export interface Library { id: string; name: string; mediaType: string }
export interface Item { id: string; libraryId: string; mediaType: string; title: string; duration: number; isMissing: boolean; isInvalid: boolean; createdAt: string | null; updatedAt: string | null }
export interface MetadataPatch {
  title?: string; subtitle?: string | null; publishedYear?: string | null; publishedDate?: string | null;
  publisher?: string | null; description?: string | null; isbn?: string | null; asin?: string | null;
  language?: string | null; narrators?: string[]; genres?: string[]; tags?: string[]; explicit?: boolean; abridged?: boolean
}
export interface Metadata extends Required<Omit<MetadataPatch, 'title'>> {
  title: string | null; authors: { id: string; name: string }[];
  series: { id: string; name: string; sequence: string | number | null }[]
}
export interface Page<T> { items: T[]; nextOffset: number | null }
export interface Pagination { limit?: number; offset?: number }
export interface Progress { id: string; userId: string; itemId: string; episodeId: string | null; duration: number; currentTime: number; isFinished: boolean; ebookProgress: number | null; updatedAt: string | null }
export interface ActionResult { message: string; details?: { label: string; value: string }[] }
export interface Context {
  readonly apiVersion: '1'; readonly plugin: Readonly<{id: string; name: string; version: string}>;
  readonly user: Readonly<{id: string; type: string}> | null;
  readonly api: {
    library: { list(): Promise<Library[]>; get(options: {id: string}): Promise<Library> };
    items: { get(options: {id: string}): Promise<Item>; list(options: Pagination & {libraryId: string}): Promise<Page<Item>> };
    metadata: { get(options: {itemId: string}): Promise<Metadata>; update(options: {itemId: string; patch: MetadataPatch}): Promise<{updated: boolean; metadata: Metadata; warnings: {code: string; message: string}[]}> };
    progress: { list(options?: Pagination & {userId?: string}): Promise<Page<Progress>> };
    storage: { get(key: string): Promise<Json>; set(key: string, value: Json): Promise<null>; remove(key: string): Promise<null>; config: {get(): Promise<{[key: string]: Json}>; set(config: {[key: string]: Json}): Promise<null>} };
    events: { subscribe(name: 'items.updated' | 'metadata.updated' | 'library.updated', callback: (event: {itemId?: string; libraryId: string}, background: Context) => void | Promise<void>): Disposer };
    jobs: { every(ms: number, callback: (background: Context) => void | Promise<void>): Disposer; after(ms: number, callback: (background: Context) => void | Promise<void>): Disposer };
    ui: { actions: {list(): Json[]}; result(result: ActionResult): ActionResult };
  };
  readonly log: {debug(message: string, data?: Json): void; info(message: string, data?: Json): void; warn(message: string, data?: Json): void; error(message: string, data?: Json): void};
  readonly errors: {create(code: string, message: string, details?: Json): Error & {code: string; details?: Json}};
  readonly lifecycle: {onCleanup(callback: (background: Context) => void | Promise<void>): Disposer};
  onDispose(callback: (background: Context) => void | Promise<void>): Disposer;
}
export interface Plugin {
  init(context: Context): void | Promise<void>;
  onEnable?(context: Context): void | Promise<void>;
  onDisable?(context: Context): void | Promise<void>;
  shutdown?(context: Context): void | Promise<void>;
  onConfigSave?(context: Context, config: {[key: string]: Json}): Promise<{config: {[key: string]: Json}}>;
  onAction?(context: Context, name: string, target: string, data: {entityId: string; promptData?: {[key: string]: Json}}): Promise<ActionResult>;
}
