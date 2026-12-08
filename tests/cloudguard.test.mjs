import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  handleEvent as handleInitEvent,
  parseIncomingEvent,
} from "../assets/initAsset/874B94F3D99032F4F0F8ABCAFB6268BF/index.mjs";

import {
  calculateDurationMinutes,
  formatWarningEmail,
  reconcileAndEvaluate,
} from "../assets/compareTimeAsset/B983B0B8C5A2FDA5666ABCFD76DC4453/index.mjs";

class MockDynamoDBDocClient {
  constructor(initialItems = []) {
    this.store = new Map(initialItems.map((item) => [item.ResourceKey, { ...item }]));
  }

  async send(command) {
    const { type, input } = command;

    if (type === "PutCommand") {
      const key = input.Item.ResourceKey;
      if (input.ConditionExpression === "attribute_not_exists(ResourceKey)" && this.store.has(key)) {
        const err = new Error("ConditionalCheckFailedException");
        err.name = "ConditionalCheckFailedException";
        throw err;
      }
      this.store.set(key, { ...input.Item });
      return {};
    }

    if (type === "UpdateCommand") {
      const key = input.Key.ResourceKey;
      const existing = this.store.get(key);
      if (input.ConditionExpression === "attribute_exists(ResourceKey)" && !existing) {
        const err = new Error("ConditionalCheckFailedException");
        err.name = "ConditionalCheckFailedException";
        throw err;
      }
      if (
        input.ConditionExpression === "WarningSentStatus = :false" &&
        (!existing || existing.WarningSentStatus !== false)
      ) {
        const err = new Error("ConditionalCheckFailedException");
        err.name = "ConditionalCheckFailedException";
        throw err;
      }
      const updated = { ...(existing || { ResourceKey: key }) };
      const vals = input.ExpressionAttributeValues || {};
      if (vals[":status"] !== undefined) updated.CurrentStatus = vals[":status"];
      if (vals[":deleted"] !== undefined) updated.CurrentStatus = vals[":deleted"];
      if (vals[":true"] !== undefined) updated.WarningSentStatus = vals[":true"];
      if (vals[":ts"] !== undefined) updated.WarningTimestamp = vals[":ts"];
      if (vals[":name"] !== undefined) updated.ResourceName = vals[":name"];
      this.store.set(key, updated);
      return {};
    }

    if (type === "ScanCommand") {
      return { Items: Array.from(this.store.values()).map((x) => ({ ...x })) };
    }

    throw new Error(`Unsupported mock command: ${type}`);
  }
}

const mockDdbCommands = {
  PutCommand: class {
    constructor(input) {
      this.type = "PutCommand";
      this.input = input;
    }
  },
  UpdateCommand: class {
    constructor(input) {
      this.type = "UpdateCommand";
      this.input = input;
    }
  },
  ScanCommand: class {
    constructor(input) {
      this.type = "ScanCommand";
      this.input = input;
    }
  },
};

describe("CloudGuard Automated Tests", () => {
  it("1. Detects successful creation events for all 9 supported AWS resource types and ignores failed calls", async () => {
    const docClient = new MockDynamoDBDocClient();
    const events = [
      {
        source: "aws.ec2",
        "detail-type": "EC2 Instance State-change Notification",
        region: "us-east-1",
        time: "2026-12-08T10:00:00Z",
        detail: { "instance-id": "i-0123456789abcdef0", state: "running" },
      },
      {
        source: "aws.ec2",
        "detail-type": "AWS API Call via CloudTrail",
        region: "us-east-1",
        time: "2026-12-08T10:00:00Z",
        detail: { eventName: "CreateVpc", responseElements: { vpc: { vpcId: "vpc-111", state: "available" } } },
      },
      {
        source: "aws.ec2",
        "detail-type": "AWS API Call via CloudTrail",
        region: "us-east-1",
        time: "2026-12-08T10:00:00Z",
        detail: { eventName: "CreateSubnet", responseElements: { subnet: { subnetId: "subnet-222", state: "available" } } },
      },
      {
        source: "aws.ec2",
        "detail-type": "AWS API Call via CloudTrail",
        region: "us-east-1",
        time: "2026-12-08T10:00:00Z",
        detail: { eventName: "CreateVolume", responseElements: { volumeId: "vol-333", status: "available" } },
      },
      {
        source: "aws.rds",
        "detail-type": "AWS API Call via CloudTrail",
        region: "us-east-1",
        time: "2026-12-08T10:00:00Z",
        detail: { eventName: "CreateDBInstance", responseElements: { dBInstanceIdentifier: "app-db-1", dBInstanceStatus: "creating" } },
      },
      {
        source: "aws.ec2",
        "detail-type": "AWS API Call via CloudTrail",
        region: "us-east-1",
        time: "2026-12-08T10:00:00Z",
        detail: { eventName: "CreateNatGateway", responseElements: { natGateway: { natGatewayId: "nat-444", state: "pending" } } },
      },
      {
        source: "aws.ec2",
        "detail-type": "AWS API Call via CloudTrail",
        region: "us-east-1",
        time: "2026-12-08T10:00:00Z",
        detail: { eventName: "AllocateAddress", responseElements: { allocationId: "eipalloc-555", publicIp: "1.2.3.4" } },
      },
      {
        source: "aws.elasticloadbalancing",
        "detail-type": "AWS API Call via CloudTrail",
        region: "us-east-1",
        time: "2026-12-08T10:00:00Z",
        detail: { eventName: "CreateLoadBalancer", responseElements: { loadBalancers: [{ loadBalancerArn: "arn:aws:elasticloadbalancing:us-east-1:123:loadbalancer/app/web/1", loadBalancerName: "web-alb", state: { code: "provisioning" } }] } },
      },
      {
        source: "aws.s3",
        "detail-type": "AWS API Call via CloudTrail",
        region: "us-east-1",
        time: "2026-12-08T10:00:00Z",
        detail: { eventName: "CreateBucket", requestParameters: { bucketName: "my-app-assets-bucket" } },
      },
      {
        source: "aws.ec2",
        "detail-type": "AWS API Call via CloudTrail",
        region: "us-east-1",
        time: "2026-12-08T10:00:00Z",
        detail: { eventName: "CreateVpc", errorCode: "Client.VpcLimitExceeded", responseElements: null },
      },
    ];

    for (const evt of events) {
      await handleInitEvent(evt, { docClient, ddbCommands: mockDdbCommands });
    }

    assert.equal(docClient.store.size, 9);
    for (const key of [
      "EC2#i-0123456789abcdef0",
      "VPC#vpc-111",
      "Subnet#subnet-222",
      "EBS#vol-333",
      "RDS#app-db-1",
      "NATGateway#nat-444",
      "ElasticIP#eipalloc-555",
      "LoadBalancer#arn:aws:elasticloadbalancing:us-east-1:123:loadbalancer/app/web/1",
      "S3#my-app-assets-bucket",
    ]) {
      const item = docClient.store.get(key);
      assert.ok(item, `Expected ${key} to be stored`);
      assert.equal(item.Threshold, 120);
      assert.equal(item.WarningSentStatus, false);
      assert.equal(item.WarningTimestamp, null);
    }

    const failedParsed = parseIncomingEvent(events[9]);
    assert.equal(failedParsed.length, 0);
  });

  it("2. Calculates resource duration accurately in minutes", () => {
    const start = "2026-12-08T10:00:00Z";
    assert.equal(calculateDurationMinutes(start, "2026-12-08T10:45:00Z"), 45);
    assert.equal(calculateDurationMinutes(start, "2026-12-08T11:59:59Z"), 119);
    assert.equal(calculateDurationMinutes(start, "2026-12-08T12:00:00Z"), 120);
    assert.equal(calculateDurationMinutes(start, "2026-12-08T12:35:00Z"), 155);
  });

  it("3. Simulated two-hour (120-minute) threshold test without waiting 2 hours", async () => {
    const createdAt = "2026-12-08T10:00:00Z";
    const docClient = new MockDynamoDBDocClient();
    const discoverResources = async () => [
      {
        resourceType: "EC2",
        resourceId: "i-sim-2hr",
        resourceName: "render-node",
        creationTimestamp: createdAt,
        currentStatus: "running",
        isMonitoredState: true,
        tags: [{ Key: "Name", Value: "render-node" }],
      },
    ];

    // T+119 minutes: should NOT trigger warning
    const beforeThreshold = await reconcileAndEvaluate(
      {},
      {
        docClient,
        ddbCommands: mockDdbCommands,
        discoverResources,
        now: "2026-12-08T11:59:00Z",
        region: "us-east-1",
      }
    );
    assert.equal(beforeThreshold.DiscoveredCount, 1);
    assert.equal(beforeThreshold.WarningCount, 0);

    // T+120 minutes: MUST trigger warning
    const atThreshold = await reconcileAndEvaluate(
      {},
      {
        docClient,
        ddbCommands: mockDdbCommands,
        discoverResources,
        now: "2026-12-08T12:00:00Z",
        region: "us-east-1",
      }
    );
    assert.equal(atThreshold.WarningCount, 1);
    assert.equal(atThreshold.Warnings[0].DurationMinutes, 120);
  });

  it("4. Generates SNS email notification with all required fields and manual review advice", () => {
    const email = formatWarningEmail(
      {
        ResourceKey: "RDS#prod-db",
        ResourceId: "prod-db",
        ResourceName: "prod-db",
        ResourceType: "RDS",
        AwsRegion: "us-east-1",
        CreationTimestamp: "2026-12-08T10:00:00Z",
        MonitoringStartTimestamp: "2026-12-08T10:00:00Z",
        CurrentStatus: "available",
        Threshold: 120,
      },
      125
    );

    assert.match(email.Message, /Resource ID:\s+prod-db/);
    assert.match(email.Message, /Resource Name:\s+prod-db/);
    assert.match(email.Message, /Resource Type:\s+RDS/);
    assert.match(email.Message, /AWS Region:\s+us-east-1/);
    assert.match(email.Message, /Creation \/ Start Time:\s+2026-12-08T10:00:00Z/);
    assert.match(email.Message, /Current Duration:\s+125 minutes \(2\.1 hours\)/);
    assert.match(email.Message, /Current Resource Status:\s+available/);
    assert.match(email.Message, /Warning Message:/);
    assert.match(email.Message, /manually review this resource/i);
    assert.match(email.Message, /never automatically stops, terminates, or deletes/i);
  });

  it("5. Prevents duplicate warnings for the same monitoring lifecycle", async () => {
    const docClient = new MockDynamoDBDocClient([
      {
        ResourceKey: "NATGateway#nat-999",
        ResourceId: "nat-999",
        ResourceName: "nat-999",
        ResourceType: "NATGateway",
        AwsRegion: "us-east-1",
        CreationTimestamp: "2026-12-08T09:00:00Z",
        MonitoringStartTimestamp: "2026-12-08T09:00:00Z",
        CurrentStatus: "available",
        Threshold: 120,
        WarningSentStatus: false,
        WarningTimestamp: null,
      },
    ]);

    const discoverResources = async () => [
      {
        resourceType: "NATGateway",
        resourceId: "nat-999",
        resourceName: "nat-999",
        creationTimestamp: "2026-12-08T09:00:00Z",
        currentStatus: "available",
        isMonitoredState: true,
        tags: [],
      },
    ];

    const firstRun = await reconcileAndEvaluate(
      {},
      { docClient, ddbCommands: mockDdbCommands, discoverResources, now: "2026-12-08T11:30:00Z" }
    );
    assert.equal(firstRun.WarningCount, 1);

    const secondRun = await reconcileAndEvaluate(
      {},
      { docClient, ddbCommands: mockDdbCommands, discoverResources, now: "2026-12-08T12:00:00Z" }
    );
    assert.equal(secondRun.WarningCount, 0);
  });

  it("6. Does not send warnings for deleted or stopped resources", async () => {
    const docClient = new MockDynamoDBDocClient([
      {
        ResourceKey: "EBS#vol-deleted",
        ResourceId: "vol-deleted",
        ResourceName: "vol-deleted",
        ResourceType: "EBS",
        AwsRegion: "us-east-1",
        CreationTimestamp: "2026-12-08T08:00:00Z",
        MonitoringStartTimestamp: "2026-12-08T08:00:00Z",
        CurrentStatus: "available",
        Threshold: 120,
        WarningSentStatus: false,
        WarningTimestamp: null,
      },
      {
        ResourceKey: "EC2#i-stopped",
        ResourceId: "i-stopped",
        ResourceName: "i-stopped",
        ResourceType: "EC2",
        AwsRegion: "us-east-1",
        CreationTimestamp: "2026-12-08T08:00:00Z",
        MonitoringStartTimestamp: "2026-12-08T08:00:00Z",
        CurrentStatus: "running",
        Threshold: 120,
        WarningSentStatus: false,
        WarningTimestamp: null,
      },
    ]);

    const discoverResources = async () => [
      {
        resourceType: "EC2",
        resourceId: "i-stopped",
        resourceName: "i-stopped",
        creationTimestamp: "2026-12-08T08:00:00Z",
        currentStatus: "stopped",
        isMonitoredState: false,
        tags: [],
      },
    ];

    const res = await reconcileAndEvaluate(
      {},
      { docClient, ddbCommands: mockDdbCommands, discoverResources, now: "2026-12-08T12:00:00Z" }
    );

    assert.equal(res.DeletedCount, 1);
    assert.equal(res.WarningCount, 0);
    assert.equal(docClient.store.get("EBS#vol-deleted").CurrentStatus, "deleted");
    assert.equal(docClient.store.get("EC2#i-stopped").CurrentStatus, "stopped");
  });

  it("7. Excludes CloudGuard's own monitoring infrastructure from tracking and warnings", async () => {
    const docClient = new MockDynamoDBDocClient();

    await handleInitEvent(
      {
        source: "aws.s3",
        "detail-type": "AWS API Call via CloudTrail",
        region: "us-east-1",
        time: "2026-12-08T08:00:00Z",
        detail: { eventName: "CreateBucket", requestParameters: { bucketName: "cloudguard-cloudtrail-12345" } },
      },
      { docClient, ddbCommands: mockDdbCommands }
    );
    assert.equal(docClient.store.size, 0);

    const reconcileRes = await reconcileAndEvaluate(
      {},
      {
        docClient,
        ddbCommands: mockDdbCommands,
        now: "2026-12-08T12:00:00Z",
        discoverResources: async () => [
          {
            resourceType: "S3",
            resourceId: "cloudguard-cloudtrail-12345",
            resourceName: "cloudguard-cloudtrail-12345",
            creationTimestamp: "2026-12-08T08:00:00Z",
            currentStatus: "active",
            isMonitoredState: true,
            tags: [],
          },
          {
            resourceType: "VPC",
            resourceId: "vpc-internal-cg",
            resourceName: "tagged-cg",
            creationTimestamp: "2026-12-08T08:00:00Z",
            currentStatus: "available",
            isMonitoredState: true,
            tags: [{ Key: "ManagedBy", Value: "CloudGuard" }],
          },
        ],
      }
    );

    assert.equal(reconcileRes.CheckedCount, 0);
    assert.equal(reconcileRes.WarningCount, 0);
    assert.equal(docClient.store.size, 0);
  });

  it("8. Syncs pending-to-available status and Name tag without resetting MonitoringStartTimestamp or duplicating warnings", async () => {
    const initialStart = "2026-12-08T10:00:00Z";
    const docClient = new MockDynamoDBDocClient([
      {
        ResourceKey: "VPC#vpc-test-123",
        ResourceId: "vpc-test-123",
        ResourceName: "vpc-test-123",
        ResourceType: "VPC",
        AwsRegion: "us-east-1",
        CreationTimestamp: initialStart,
        MonitoringStartTimestamp: initialStart,
        CurrentStatus: "pending",
        Threshold: 120,
        WarningSentStatus: false,
        WarningTimestamp: null,
      },
    ]);

    const discoverResources = async () => [
      {
        resourceType: "VPC",
        resourceId: "vpc-test-123",
        resourceName: "Test-VPC",
        creationTimestamp: null,
        currentStatus: "available",
        isMonitoredState: true,
        tags: [{ Key: "Name", Value: "Test-VPC" }],
      },
    ];

    // T+5 minutes: should sync status pending -> available and name, with 0 warnings
    const syncRes = await reconcileAndEvaluate(
      {},
      {
        docClient,
        ddbCommands: mockDdbCommands,
        discoverResources,
        now: "2026-12-08T10:05:00Z",
        region: "us-east-1",
      }
    );

    assert.equal(syncRes.WarningCount, 0);
    const syncedItem = docClient.store.get("VPC#vpc-test-123");
    assert.equal(syncedItem.CurrentStatus, "available");
    assert.equal(syncedItem.ResourceName, "Test-VPC");
    assert.equal(syncedItem.MonitoringStartTimestamp, initialStart);
    assert.equal(syncedItem.CreationTimestamp, initialStart);
    assert.equal(syncedItem.WarningSentStatus, false);

    // T+120 minutes: should send exactly one warning using the original MonitoringStartTimestamp
    const warnRes = await reconcileAndEvaluate(
      {},
      {
        docClient,
        ddbCommands: mockDdbCommands,
        discoverResources,
        now: "2026-12-08T12:00:00Z",
        region: "us-east-1",
      }
    );
    assert.equal(warnRes.WarningCount, 1);
    assert.equal(warnRes.Warnings[0].DurationMinutes, 120);
    assert.match(warnRes.Warnings[0].Message, /Resource Name:\s+Test-VPC/);
    assert.match(warnRes.Warnings[0].Message, /Current Resource Status:\s+available/);

    // T+125 minutes: no duplicate warning
    const dupRes = await reconcileAndEvaluate(
      {},
      {
        docClient,
        ddbCommands: mockDdbCommands,
        discoverResources,
        now: "2026-12-08T12:05:00Z",
        region: "us-east-1",
      }
    );
    assert.equal(dupRes.WarningCount, 0);
  });
});
