import fs from 'node:fs/promises';
import path from 'node:path';
import { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand, HeadBucketCommand } from '@aws-sdk/client-s3';
import { config } from './config.js';

// Photo storage: S3-compatible bucket in production, local folder in development.
export interface Storage {
  put(key: string, body: Buffer, contentType: string): Promise<void>;
  get(key: string): Promise<Buffer>;
  del(key: string): Promise<void>;
  check(): Promise<void>;
}

class LocalStorage implements Storage {
  constructor(private dir: string) {}
  private p(key: string) {
    const safe = key.replace(/\.\./g, '');
    return path.join(this.dir, safe);
  }
  async put(key: string, body: Buffer) {
    const f = this.p(key);
    await fs.mkdir(path.dirname(f), { recursive: true });
    await fs.writeFile(f, body);
  }
  async get(key: string) {
    return fs.readFile(this.p(key));
  }
  async del(key: string) {
    await fs.rm(this.p(key), { force: true });
  }
  async check() {
    await fs.mkdir(this.dir, { recursive: true });
    const f = this.p('.health');
    await fs.writeFile(f, String(Date.now()));
    await fs.readFile(f);
  }
}

class S3Storage implements Storage {
  private s3: S3Client;
  constructor(private bucket: string) {
    this.s3 = new S3Client({
      region: config.s3.region,
      endpoint: config.s3.endpoint || undefined,
      forcePathStyle: config.s3.forcePathStyle,
      credentials: config.s3.accessKeyId
        ? { accessKeyId: config.s3.accessKeyId, secretAccessKey: config.s3.secretAccessKey }
        : undefined,
    });
  }
  async put(key: string, body: Buffer, contentType: string) {
    await this.s3.send(new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: body, ContentType: contentType }));
  }
  async get(key: string) {
    const r = await this.s3.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
    const bytes = await r.Body!.transformToByteArray();
    return Buffer.from(bytes);
  }
  async del(key: string) {
    await this.s3.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }
  async check() {
    await this.s3.send(new HeadBucketCommand({ Bucket: this.bucket }));
  }
}

export const storage: Storage =
  config.storage === 'local' ? new LocalStorage(config.localDir) : new S3Storage(config.s3.bucket);
