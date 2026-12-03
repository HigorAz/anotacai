export type ModelErrorCode =
  | 'url-refused' // the address is not https on GitHub or its release storage
  | 'http' // the server answered with an error, or with something that is not the file
  | 'network' // the connection failed or broke; what arrived is kept for the next try
  | 'stalled' // no bytes for a while; what arrived is kept for the next try
  | 'cancelled' // the caller asked to stop; what arrived is kept for the next try
  | 'size' // the file does not have the pinned size
  | 'checksum' // the file does not have the pinned SHA-256
  | 'archive' // the archive is not the one expected, or holds something refused
  | 'no-space'
  | 'busy' // another process is installing this model
  | 'disk'; // a file could not be read, written or moved, for example one that is in use

export class ModelError extends Error {
  readonly code: ModelErrorCode;
  constructor(code: ModelErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'ModelError';
    this.code = code;
  }
}
