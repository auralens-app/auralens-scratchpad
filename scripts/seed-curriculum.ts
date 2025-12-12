
import { DynamoDBClient, ScanCommand, DeleteItemCommand, PutItemCommand } from '@aws-sdk/client-dynamodb';
import { S3Client, ListObjectsV2Command, DeleteObjectsCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { marshall } from '@aws-sdk/util-dynamodb';
import * as fs from 'fs';
import * as path from 'path';

// CONFIGURATION
const REGION = process.env.AWS_REGION || 'us-east-1';
const SESSION_TABLE = 'AuralensSessionDefinition';
const PATH_TABLE = 'AuralensLearningPath';
const CONTENT_BUCKET = 'auralens-session-content-823292484698'; // Hardcoded from discovery
const SESSIONS_DIR = path.join(__dirname, '../sample-sessions');

const ddb = new DynamoDBClient({ region: REGION });
const s3 = new S3Client({ region: REGION });

async function wipeDynamoTable(tableName: string, keyName: string) {
    console.log(`Scanning table ${tableName}...`);
    const scanCmd = new ScanCommand({ TableName: tableName });
    const result = await ddb.send(scanCmd);

    if (!result.Items || result.Items.length === 0) {
        console.log(`Table ${tableName} is already empty.`);
        return;
    }

    console.log(`Deleting ${result.Items.length} items from ${tableName}...`);
    const deletePromises = result.Items.map(item => {
        return ddb.send(new DeleteItemCommand({
            TableName: tableName,
            Key: { [keyName]: item[keyName] }
        }));
    });

    await Promise.all(deletePromises);
    console.log(`Table ${tableName} wiped.`);
}

async function wipeS3Bucket(bucketName: string) {
    console.log(`Listing objects in bucket ${bucketName}...`);
    const listCmd = new ListObjectsV2Command({ Bucket: bucketName });
    const result = await s3.send(listCmd);

    if (!result.Contents || result.Contents.length === 0) {
        console.log(`Bucket ${bucketName} is already empty.`);
        return;
    }

    console.log(`Deleting ${result.Contents.length} objects from ${bucketName}...`);
    const deleteCmd = new DeleteObjectsCommand({
        Bucket: bucketName,
        Delete: {
            Objects: result.Contents.map(obj => ({ Key: obj.Key })),
            Quiet: true
        }
    });

    await s3.send(deleteCmd);
    console.log(`Bucket ${bucketName} wiped.`);
}

async function seedSessions() {
    const files = fs.readdirSync(SESSIONS_DIR).filter(f => (f.startsWith('reading-') || f.startsWith('math-') || f.startsWith('science-')) && f.endsWith('.json'));
    console.log(`Found ${files.length} session files to seed.`);

    for (const file of files) {
        const filePath = path.join(SESSIONS_DIR, file);
        const content = fs.readFileSync(filePath, 'utf-8');
        const session = JSON.parse(content);
        const s3Key = `${session.sessionId}.json`;

        // 1. Upload to S3
        await s3.send(new PutObjectCommand({
            Bucket: CONTENT_BUCKET,
            Key: s3Key,
            Body: content,
            ContentType: 'application/json'
        }));

        // 2. Put metadata in DynamoDB
        if (!session.metadata) {
            console.warn(`Skipping ${file} - no metadata`);
            continue;
        }

        const item = {
            sessionId: session.sessionId,
            s3Key: s3Key,
            topic: session.metadata.topic || 'phonics',
            difficulty: session.metadata.difficulty || 'beginner',
            title: session.metadata.title,
            // Add other metadata fields for indexing/display without fetching full JSON
            estimatedDuration: session.metadata.estimatedDuration,
            pedagogicalRationale: session.metadata.pedagogicalRationale,
            targetSkills: session.metadata.targetSkills
        };

        await ddb.send(new PutItemCommand({
            TableName: SESSION_TABLE,
            Item: marshall(item, { removeUndefinedValues: true })
        }));

        process.stdout.write('.');
    }
    console.log('\nSessions seeded successfully.');
}

async function seedLearningPaths() {
    const files = fs.readdirSync(SESSIONS_DIR).filter(f => f.startsWith('learning-path-') && f.endsWith('.json'));
    console.log(`Found ${files.length} learning path files.`);

    for (const file of files) {
        const pathFile = path.join(SESSIONS_DIR, file);
        const content = fs.readFileSync(pathFile, 'utf-8');
        const learningPath = JSON.parse(content);

        await ddb.send(new PutItemCommand({
            TableName: PATH_TABLE,
            Item: marshall(learningPath, { removeUndefinedValues: true })
        }));

        console.log(`Learning Path '${learningPath.title}' (${file}) seeded.`);
    }
}

async function main() {
    console.log('STARTING CURRICULUM SEEDING...');

    try {
        // 1. Cleanup
        await wipeDynamoTable(SESSION_TABLE, 'sessionId');
        await wipeDynamoTable(PATH_TABLE, 'pathId');
        await wipeS3Bucket(CONTENT_BUCKET);

        // 2. Seed
        await seedSessions();
        await seedLearningPaths();

        console.log('✅ SEEDING COMPLETE');
    } catch (error) {
        console.error('❌ SEEDING FAILED:', error);
        process.exit(1);
    }
}

main();
