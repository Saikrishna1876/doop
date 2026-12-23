type Owner = 'server' | 'actor'
export interface ConversionBackup {
  format: 1
  canvasId: string
  frameId: string
  owner: Owner
  version: number
  convertedVersion: number
  original: string
  definitions: string
  converted: string
  checksum: string
}

export type MaintenanceResult =
  | 'applied'
  | 'restored'
  | 'already-applied'
  | 'already-restored'
  | 'conflict'
  | 'invalid'
  | 'busy'
