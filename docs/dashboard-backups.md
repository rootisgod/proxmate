# Back up or restore Proxmate

Manual lab test checkmarks are browser-local, deployment-owned preferences. They never reach the dashboard database and are excluded from both backup formats.

Home startup choice, starred VMs and saved lab IDs, selected icons, maintenance display deadlines, the notification read time and recent browser connections are also deployment-owned browser preferences. They are scoped by origin and server ID and excluded from both formats. A recent connection keeps only node, VM ID, name, connection type and time. It carries no guest address, credential or session token and never authorizes a connection. VM notes remain part of the VM configuration on Proxmox. Troubleshooting explanations are computed on demand.

## Specification and implementation plan

Protect the work stored in the dashboard and let an administrator move reusable definitions to another cluster. Both operations belong under **Resources → Backup & restore** and must work on a new dashboard before its first connection.

| Backup | Contents | Restore behavior |
| --- | --- | --- |
| Complete dashboard | All persistent application database tables, including scripts, credentials and defaults, server connection and archives, guest bindings, builds, answers, schedules, policies and job history | Replace the destination dashboard in one SQLite transaction. Re-encrypt secrets with the destination key, disconnect the recovered server, disable schedules and policies, interrupt unfinished work and invalidate outstanding execution approvals. |
| Portable configuration | Custom library scripts, current lab packs with their embedded scripts, and saved guided builds with portable snapshots | Preview each item, select new definitions and merge them. A saved build becomes a single-machine lab so the operator can choose destination media, placement and logins at deployment. Retain existing definitions and report name conflicts. Show saved builds missing portable snapshots. |

A Windows domain lab uses the existing records and backup format. Its domain name, join account name, ordered steps, frozen desktop helper or versioned member task and password prompts are portable definitions. The deployment’s optional `dns_from` choice and the controller relationship in encrypted task checkpoints are complete recovery data. Resolved IPs, credentials, job IDs and approvals stay out of portable definitions. The worker checks the deployment and both VM identities again before resolving DNS on a reviewed continuation. Older runs without a DNS binding keep their network DNS.

1. Add a versioned, size-bounded, passphrase-encrypted file format and authenticated export, preview and restore endpoints. Use the existing database, lab-pack reader and script validation. No uploaded SQL or filesystem paths are executed.
2. Bind the preview to the encrypted file and destination state. Require explicit confirmation, dashboard password for full export and replacement, and an idle destination before replacement. Keep preview free of writes. Recheck inside the restore transaction.
3. Add download and restore workflows to the dashboard, Help and API docs. Keep files and passphrases out of logs, browser storage and server-side staging.
4. Verify full recovery with different encryption keys, portable migration between different server IDs, conflict handling, stale previews, wrong passwords, tampering and rollback. Exercise the published image locally before live deployment.

Lab power jobs belong to **complete dashboard recovery**. Their encrypted job payloads, original deployment links and logs remain in job history. Outstanding power and VM backup plans are invalidated on restore. Unfinished power changes and VM backups become interrupted and require inspection and fresh review before any new attempt. Portable configuration excludes these jobs, execution approvals, local machine bindings and current power states.

Capacity readings, selection and backup scan results are temporary UI state. VM backup files stay on Proxmox storage. Neither dashboard export contains those archives or guest disks.

VM action jobs, snapshot expiry and lab maintenance timers are complete recovery data. Their encrypted payloads and results use the existing jobs and records format. Active timers become disabled on restore and require fresh review. Older backups with no timers remain valid. Portable imports contain no timers, running jobs, Proxmox snapshots, VM display sessions, hardware history samples or credentials. Host media and Proxmox disks belong to the deployment. An operator must cancel pending maintenance timers before replacing or disconnecting a server.

Temporary VM lifetimes are complete recovery data. A reviewed single build may have a temporary choice in its encrypted job and a frozen set of writable volumes in the build record. The one-time timer is inserted in the transaction marking the build successful. Full recovery disables it and interrupts unfinished expiry jobs. No timer is inferred for older builds. Neither the timer nor approval to delete survives saving a build for reuse, exporting a lab or importing portable definitions.

Guest update jobs and the latest per-VM summary in encrypted `guest-updates` records are complete recovery data. Results carry the server ID, VM identity, job ID, check time, counts, restart flags and optional snapshot name or fixed failure reason. An older backup simply has no results. Restored results are historical. A restore never queues a check, package install or restart. Portable exports exclude update state and all saved logins. Update repositories, actual guest packages and snapshots remain on the deployment.

Lab checkpoint proofs (lab-checkpoints), verified generation changes following explicit rollback (lab-generations) and the optional removed-role list and retirement time in lab-runs are server-bound complete recovery data. Full restore re-encrypts them with the destination key. They carry no transferable permission to control a new server. Backups without these records work with the original creation identity. Checkpoint images live on Proxmox. Proofs ignore the parent link that can change as older snapshots are deleted. Earlier proofs that included the parent still require an exact match. Removing a member VM or a checkpoint snapshot retires the affected proofs. A restored proof is always rechecked against the live deployment. The portable format excludes all deployment history, checkpoint proofs, generations and timers. Cloning and rebuilding only read placement hints from local creation jobs and always require a fresh review.

Lab packs include public shared defaults, symbolic predecessor references, per-role check IDs and versioned practice company tasks as **portable definitions**. Resolved names, addresses and requested setup overrides stay local to the deployment. Hand-authored scripts or literal defaults can still contain sensitive information. Inspect them before sharing.

**Complete recovery data** includes the encrypted deployment reviews, execution context and task checkpoints (including `lab_inputs` and practice settings), the requested `baseline` and role lists in `lab-runs`, the optional `restored_at` marker, `lab-readiness` jobs with dependencies, and `lab-reports` keyed by job ID. Reports retain check IDs, display labels, results, fixed troubleshooting hints and timestamps without guest output. Build evidence includes the expected initial hardware digest and generated Windows answer volume when applicable. The existing complete backup format re-encrypts these records on restore. A missing baseline or report on older deployments grants no automatic work. Restoring a dashboard never reruns these checks or restores a VM snapshot.

The same complete format includes the original and replacement role job IDs, guest setup attempts, continuation reviews, task successors, partial cleanup receipts, the local network plan and its creation and removal jobs, per-role services, address, platform and desktop choices, and user test reviews, jobs and reports. They use the encrypted plan, job and record stores and the existing dependency and lab job tables. Historical runs without these fields remain readable. The live deployment view and walkthrough are derived on demand. Portable exports omit these bindings, attempts, reports and approvals.

The actual SDN zone, switch, subnet, host routes, guest network settings and running sessions belong to the deployment. Restoring a dashboard neither creates nor deletes them. After a restore, verify routing and reconcile the current machines and network with the recorded deployment before approving any action.

The actual ISO files, guest directory, documents, VM disks and Proxmox snapshots are **deployment-owned**. Keep separate guest backups. A reset uses fresh local confirmation and still requires matching creation and checkpoint evidence.

## Recover the same lab

Choose **Complete dashboard**, enter a backup passphrase of at least 12 characters and your current dashboard password, then download the file. Keep the passphrase separately. The export takes a consistent database snapshot while Proxmate is online. Use HTTPS or a trusted local connection for this administrator workflow.

On the destination, sign in, select the file, enter its passphrase and choose **Preview restore**. Check the source, counts and destination. Download the destination's own complete backup first if you might need to undo the replacement. Finish active jobs and disable enabled schedules and backup policies. Confirm replacement and supply the destination dashboard password. After restore, open **Server settings**, verify the recovered address and reconnect. Inspect any interrupted work on Proxmox before retrying it. Re-enable the schedules and policies you want.

The destination keeps its dashboard password, API token, session and encryption keys. VM disks, ISO files, the Compose file, container environment, browser preferences (including the local `proxmate.appearance` choice of Dark, Light or System) and manually placed files in the data volume belong to the installation. Keep a separate CT or volume backup for those files and installation identity. Stop the old dashboard before enabling automation on its replacement.

Temporary browser ISO uploads, partial downloads and their open handles are deployment-owned scratch data. Neither recovery format transfers them. ISO files on Proxmox and in the mounted library remain external. Completed media jobs participate in normal encrypted job history. After a restart, check the destination and stage any unpublished file again. Importing history cannot publish an upload.

## Move to another cluster

Choose **Portable configuration** and download the encrypted file. On the destination, connect the intended Proxmox server before importing labs. Custom scripts can be imported into a disconnected dashboard. Preview the file, select the definitions you want and choose **Import selected**. Matching definitions are skipped. Two same-named labs conflict if their effective role order differs, even when their roles and scripts are otherwise identical. Repackaging the same definition in a different ZIP still counts as a match. For a conflicting definition, rename it in the source or destination and preview a fresh export. Imported labs appear under **Labs**. Review local ISOs, templates, target machines and login choices when deploying. Importing a definition creates no guests or jobs.

Reusable scripts and lab files include their original code. Review them for embedded addresses or hard-coded credentials before sharing a portable backup. Credential records, VM bindings, job history, schedules and private installation inputs stay local in this workflow. Historical saved builds without a portable snapshot can be recovered in complete mode or re-reviewed and saved before migration.

## File and recovery contract

Format 1 uses scrypt and AES-256-GCM with fresh random salt and nonce for every export. The encrypted file limit is 64 MiB. For larger databases use an offline data-volume backup. Keep a matching Proxmate version available for disaster recovery. Unsupported formats or database layouts fail before replacement. A cancelled or failed restore leaves the previous dashboard data in place.
