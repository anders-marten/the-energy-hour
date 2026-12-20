import test from "node:test";
import assert from "node:assert/strict";
import { S3Client, CreateBucketCommand, PutObjectCommand, HeadObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

test("creates and completes a presigned upload against isolated S3", async () => {
  const s3 = new S3Client({
    region: "us-east-1",
    endpoint: "http://127.0.0.1:8791",
    forcePathStyle: true,
    // Match admin's getS3(). The upload body isn't available at signing time,
    // so the SDK's default checksum would describe an empty object.
    requestChecksumCalculation: "WHEN_REQUIRED",
    credentials: { accessKeyId: "local-storage", secretAccessKey: "local-storage-only" },
    maxAttempts: 1
  });
  await s3.send(new CreateBucketCommand({ Bucket: "the-energy-hour-admin-test" })).catch(() => {});

  const key = "uploads/test-track/test-upload.txt";
  const url = await getSignedUrl(s3, new PutObjectCommand({
    Bucket: "the-energy-hour-admin-test",
    Key: key,
    ContentType: "text/plain"
  }), { expiresIn: 900 });

  const response = await fetch(url, {
    method: "PUT",
    headers: { "Content-Type": "text/plain" },
    body: "test lyrics"
  });
  assert.equal(response.ok, true, `Presigned PUT returned HTTP ${response.status}`);

  const head = await s3.send(new HeadObjectCommand({
    Bucket: "the-energy-hour-admin-test",
    Key: key
  }));
  assert.equal(head.ContentLength, 11);
});
