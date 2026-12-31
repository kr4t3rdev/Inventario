import type { PrivateR2Config } from './private-r2-writer'

type PrivateR2AbsenceConfig = Pick<PrivateR2Config, 'mode' | 'accountId' | 'bucket' | 'accessKeyId' | 'secretAccessKey'>

// RED: fail closed until the read-only R2 absence proof is implemented.
export function createPrivateR2AbsenceProbe(_config: PrivateR2AbsenceConfig): (objectKey: string) => Promise<boolean> {
  throw new Error('Private R2 absence not implemented')
}
