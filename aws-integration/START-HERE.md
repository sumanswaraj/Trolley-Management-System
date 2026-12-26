# Add Trolley Management Software to an existing AWS app

Deploy the trolley module on a dedicated HTTPS hostname, such as
`trolley.example.com`. Add a **Trolley Management Software** link on the host app's
home page that opens that hostname in the same tab. The module uses paths
such as `/api/state` from the root of its hostname. Configure host-based
routing on the existing load balancer if it can reach the new service.

The package uses the trolley app's existing sign-in and roles. A home-page
link does not transfer the host session. If your rollout requires shared
sign-in, arrange identity-provider integration and role mapping before rollout.
Keep account access enforced by the trolley module regardless of who sees
the link on the home page.

## Contents

- `trolley-app/` contains the production server, Dockerfile, lockfile, and
  operations documentation.
- `ecs/task-definition.example.json` is a Fargate starting point for an
  existing ECS deployment.
- `host-app/home-link.example.html` shows the only host UI change needed
  for a link with separate sign-in.
- `SOURCE-COMMIT.txt` identifies the packaged repository revision.

## Staging on ECS Fargate

1. Choose a staging trolley hostname. Provision a dedicated database on an
   authenticated MongoDB 8 replica set or Atlas cluster with transactions.
   Require TLS and allow network access from the task only. Use a database
   account limited to this database. For the first startup set a unique
   admin password of at least 12 characters. Put the MongoDB URI and bootstrap
   password in AWS Secrets Manager as separate plaintext-value secrets. If you
   use signed readers, add `DEVICE_ENCRYPTION_KEY` as a separate secret with
   64 random hexadecimal characters and retain it across releases.
2. Build from `trolley-app/` for `linux/amd64`, matching the example task.
   Use a unique image tag and push it to an ECR repository in the target account.
   The commands assume the AWS CLI already has access to that ECR repository.
   Set the three shell variables for your environment before running them.

   ```sh
   AWS_REGION=us-east-1
   ECR_REGISTRY=123456789012.dkr.ecr.us-east-1.amazonaws.com
   IMAGE_TAG=staging-9eb88d4
   IMAGE="$ECR_REGISTRY/trolley-management-software:$IMAGE_TAG"

   aws ecr get-login-password --region "$AWS_REGION" |
     docker login --username AWS --password-stdin "$ECR_REGISTRY"
   docker build --platform linux/amd64 -t "$IMAGE" ./trolley-app
   docker push "$IMAGE"
   ```

   Use the immutable image digest in the task definition once ECR provides it.
3. Copy the example task definition and replace all placeholder values.
   Pre-create its CloudWatch Logs group with your retention policy. Give the
   ECS **task execution role** permission to pull the image, write to that
   log group, and read only the required secrets. Include KMS permissions if
   a customer-managed key protects those secrets. Add the optional reader
   secret to the same `secrets` array if needed. Set the private subnet and
   security group in the ECS service. The task needs a route to ECR, CloudWatch
   Logs, Secrets Manager, and the chosen MongoDB endpoint. Register the task
   definition in your AWS account and use the resulting revision in an ECS
   service. Start with one staging task. Size it after checking staging load.
4. Add an HTTPS listener rule matching the trolley hostname. Route it to a
   dedicated target group with target type **IP**, protocol **HTTP**, port
   **8080**, and health check **GET /api/health** expecting **200**. Attach an
   ACM certificate covering the trolley hostname to the HTTPS listener and
   route DNS to the load balancer. Preserve the original client `Host` header,
   including any port, because the app compares browser POST origins against
   it. Use the load balancer's security group as the task's inbound source.
   Serve staging over HTTPS so secure cookies and camera scanning work.
5. In the host application, set the module link to the staging URL and use
   the host's existing navigation component and visibility rules. Keep the
   trolley URL in the host's environment-specific configuration, and copy
   the same link into production only after staging works.

## Existing EC2 deployment

Run the container under your existing service manager or deployment tooling.
Set `NODE_ENV=production`, `SECURE_COOKIE=true`, `MONGODB_URI`,
`MONGODB_DB`, and the bootstrap password. Set `HOST=0.0.0.0` and `PORT=8080`
inside a container. Publish its port on loopback for a same-instance reverse
proxy, or restrict access to it with the load balancer security group.
Configure the existing HTTPS proxy to forward the trolley hostname and preserve
`Host`. See `trolley-app/README.md` for Node.js and Docker Compose alternatives.

## Verify and release

- Check `https://<trolley-host>/api/health` and the startup log for
  `"storage":"mongodb"`. Open the host home page and follow the new link.
  Confirm admin and ordinary-user sign-in through the HTTPS route. Test
  named accounts, role and location grants, and sign-out. Browser login
  throttling currently uses the immediate peer IP. When using an ALB, test
  failed-login behavior in staging and account for shared throttling across
  users behind a proxy.
- In staging, import a small CSV, verify the mapping preview, record a
  departure and confirm receipt. Scan a printed trolley tag with a phone if
  the rollout includes scanning. Restart the task and confirm the records
  persist. Verify backups and restoration before using production data.
- Promote the tested image digest to production with separate production
  secrets, database, and hostname. Keep the previous task revision and the
  prior host-app configuration. To roll back the service, redeploy the
  previous revision after checking database compatibility. If the service
  needs to be taken out of navigation, hide the link through the host config.
- Existing plant records are migrated separately. The package starts against
  the database you configure and supports CSV imports for master data. Review
  the mapping and backup plan before migrating any movement history or accounts.
