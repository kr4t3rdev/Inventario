import { GetObjectCommand, PutObjectCommand, type S3Client } from '@aws-sdk/client-s3'
import { createPrivateS3Transport } from './private-s3-transport'

/** Adapts an already configured official client; never constructs a client or reads credentials. */
export function createPrivateS3SdkTransport(bucket: string, client: S3Client) {
  return createPrivateS3Transport(bucket, {
    putObject: input => client.send(new PutObjectCommand(input)),
    getObject: input => client.send(new GetObjectCommand(input)),
  })
}
