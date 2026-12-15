# Portable lab packs

A lab pack describes how to create a lab on a fresh Proxmate installation. Keep its files in Git and share a ZIP with `lab.yaml` at the root. From the folder, use `zip -r ../lab.zip lab.yaml tasks/` or PowerShell's `Compress-Archive -Path lab.yaml,tasks -DestinationPath ../lab.zip`. The receiver needs Proxmate, compatible installation media or prepared templates, and guest access to any repositories the installer or tasks use. The dashboard includes a downloadable Ubuntu cloud example with one package and one bundled Ansible task.

**Labs → Blueprints** supplies editable starting points. `GET /api/simple/labs/blueprints` returns each starter's operator guidance and its `design`, a ready-to-edit authoring request for `POST /api/simple/labs/packs`. Saving resolves the listed script references and writes a standard create-only v1 pack. The ZIP remains usable without the gallery. Local media, credentials, member DNS choices and deployment approval stay on the destination dashboard.

## File format

Version 1 defines new guests. Version 2 adds task lists for existing VMs and can mix these with newly provisioned machines. The dashboard writes version 1 for a create-only lab and version 2 when any role uses an existing VM. A dashboard that supports only version 1 rejects a version 2 pack.

```yaml
version: 1
name: Development lab
machines:
  dc01:
    os: windows
    source:
      kind: iso
      hint: Windows-Server-2025.iso
      edition: Windows Server 2025 Standard (Desktop Experience)
    settings:
      cores: 2
      memory: 4096
      disk: 64
    tasks:
      - run: windows-domain-controller
        version: 1
        with:
          domain_name: dev.example.test
          dsrm_password: {prompt: restore_password}
  web01:
    os: ubuntu
    source: {kind: iso, hint: ubuntu-24.04-live-server-amd64.iso}
    after: [dc01]
    tasks:
      - run: linux-package
        version: 1
        with: {package: curl}
      - file: tasks/tools.yml
        with: {name: LabTools}
scripts:
  tasks/tools.yml:
    name: Create tools directory
    platform: linux
    kind: ansible
    parameters: {name: Directory name}
    defaults: {name: LabTools}
```

`tasks/tools.yml` is a guest task list, for example

```yaml
- name: Create the tools directory
  ansible.builtin.file:
    path: "/opt/{{ proxmate_inputs.name }}"
    state: directory
    mode: '0755'
```

### Machine and task contracts

- Each key under `machines` identifies one role. `after` names prerequisites in the same pack. Each prerequisite must finish successfully, including its guest tasks. Among roles whose prerequisites are satisfied, declaration order decides which is reviewed next. Portable backup uses that effective order when comparing same-named labs. Domain membership, DNS changes and other guest configuration require explicit tasks.
- Supported operating systems are `windows`, `ubuntu`, `debian` and `rocky`. Choose the guided installer's supported `iso`, `template` or Ubuntu `cloud` source. The hint is a filename or display name. A named Windows ISO edition must match the destination's inspected image. The pack holds neither installation images nor template disks.
- Portable settings follow the guided planner. Memory is in MiB and disk sizes are in GiB. Settings include hardware, VM or template purpose, Windows setup choices and data disks, Linux profile and username, Ubuntu setup options, and optional Linux password login. Omitted settings use guided defaults. Template sources inherit from the selected template. Credentials, machine IDs, media volume IDs, addresses, keys, storage and bridge names belong to the destination.
- Tasks run in list order. `run` selects a catalog contract by ID and version. The receiving Proxmate supplies that built-in implementation. `file` selects source bundled in the ZIP. Export captures the script body, inputs and defaults from the chosen build review, including library examples. Later library edits cannot change that copy.
- Store scripts directly under `tasks/` as Ansible task lists (`.yml`, `.yaml`), guest PowerShell (`.ps1`) or guest shell (`.sh`). Use Proxmate's supported guest modules. Portable Ansible interpolation accepts simple `{{ proxmate_inputs.name }}` argument references. Controller lookups, roles, includes and controller-local file sources fall outside v1. Inspect embedded code before approving it. It runs with the guest management login and includes anything its author hardcoded.
- A password-typed built-in input uses `{prompt: input_name}`. The receiving operator supplies a fresh value for that machine during review. The machine login is collected separately. Use distinct prompt names when separate secrets are needed.
- V1 admits up to 20 machines, 50 task selections per machine and 32 script files. ZIP and expanded payloads are bounded at 2 MiB, the manifest at 128 KiB, and individual script bodies at 100,000 characters. Repeated selections count towards an 8 MiB aggregate script budget. Machine keys use up to 15 letters, digits or hyphens and start with a letter. Destination names follow the guided planner's 12-character limit. Unknown versions, unexpected files, unsafe paths and dependency cycles fail validation.

## Shared inputs and machine outputs

These optional fields work in versions 1 and 2. Leave them out to keep a fixed input. In the editor, pick the source beside the input. Write the same object in a design task’s `params` or a manifest task’s `with`.

| Source | Value | Contract |
| --- | --- | --- |
| Ask once at setup | `{"shared":"domain","default":"lab.example.test"}` | Public text, DNS domain, company or choice input. Use up to 40 distinct keys, each a lowercase letter followed by up to 39 lowercase letters, digits or underscores. All uses of a key need the same valid default. |
| Hostname | `{"from":"db01","field":"hostname"}` | Use the reviewed destination name, which can differ from the role key. |
| Verified IPv4 | `{"from":"db01","field":"ipv4"}` | Use the original verified IPv4 address only if the guest agent still reports it on a VM network adapter. |

A machine output requires an ordinary text input in a bundled Ansible script. List the source directly in the receiving role’s `after`. The source must be a new working VM. Existing roles can receive values with the usual version 2 approvals. Each attempt checks the deployment, the original creation job, both machines and the source login record before compiling that step. A failed check stops execution. No outputs or credentials are saved into the pack. Use a password prompt for secrets.

Inspection returns `values` with the shared defaults. Supply an optional top-level `values` object of string overrides at deployment review. Each use must accept the value. The review shows the resulting inputs and keeps machine references symbolic until execution. For a working example inspect **Web & database**. Its bundled script writes the database name and address to `/etc/lab-database.env` on the web VM. Setting up database access remains a separate exercise.

## Readiness and reset points

Add an optional machine-level `checks` array of up to eight distinct IDs to a new working guest. Discover the platform and description of each check with `GET /api/simple/labs/features`. A service name takes the form `service:nginx` or `service:W32Time`. Use a letter or digit followed by at most 62 letters, digits, underscores, dots, @ signs or hyphens. Supply service names only. Checks use fixed guest-local commands, addresses and ports.

An omitted list schedules no checks for that role unless an initial checkpoint is requested. Selected checks always include guest sign-in first. For a domain controller or membership check with a corresponding automated setup step, the review pins the chosen domain in `expected_domain`. The guest must still belong to that domain. One job waits for every role to succeed. A blocked build prevents the job from running. The deployment’s `status` covers the builds. Inspect `readiness.status`, `results` and `checked_at` separately. A failed sign-in skips the remaining checks on that guest. A failed check leaves the lab available for inspection. A restore or removal makes the old results stale.

For an all-new working lab, opt in at deployment review with `baseline:true`. Review the generated snapshot name and approve with `baseline_confirmed:true`. After every check passes, Proxmate verifies the original configurations, shuts the lab down, removes only the generated Windows answer ISOs for those builds, snapshots the stopped guests and starts them in dependency order. Use snapshot-capable storage. A partial capture is not a lab checkpoint. Check `readiness.checkpoint_saved` and the job log, including restart results. A saved point records disks and configuration, without RAM. Keep independent backups.

Use **Check again…** after correcting an issue. POST `{}` to the deployment’s `/readiness/plan` and approve its exact machines and logins through `/readiness/run` with `plan_id` and `confirmed:true`. Use the selected server header on both requests. Rechecks never save a new reset point. Save a checkpoint manually if needed.

## Windows domain lab

Choose **Windows domain lab** from **Create machine** or **Labs**. It creates two new Windows Server ISO definitions. The controller task `windows-domain-controller` version 1 promotes the first server, installs DNS, verifies the forest and directory shares and adds the desktop management consoles. Use Desktop Experience, a stable address, the built-in Administrator and a separate DSRM recovery password. The member waits for every controller step to succeed.

- **Finish on the member** embeds the `example-win-join` task as a script file. It stages a desktop helper using its public `domain` input. The operator configures member DNS and runs the script as administrator after the builds finish. Extra member steps run before that manual join.
- **Join automatically** selects `windows-domain-member` version 1. Its `with` mapping contains a `domain_name`, a short `join_user` such as `LabJoin`, and `join_password: {prompt: join_password}`. Supply an account with join rights and a fresh 12–128 character password during setup. The task checks domain discovery, refuses controllers or members of another domain, joins, restarts if needed and checks the secure channel before later steps. It leaves a member of the same domain joined and verifies it. A single VM cannot be both controller and member.

By default existing DNS must resolve the domain. Pack inspection can return `machines[].dns_sources` for a new ISO member with a direct `after` dependency on a new ISO controller of the same domain. The receiving operator may set `bindings.<member>.dns_from` to one listed key for this deployment. Check the returned `machines[].plan.dns_from` before confirmation. This choice stays outside the ZIP and is recorded as `machines[].dns_from` on the deployment.

For that choice, Proxmate checks both machine identities and matches the controller’s verified IPv4 address to its guest-agent report on a VM adapter, including on a reviewed task retry. The member checks the controller’s SRV record and requires a single active IPv4 adapter. It replaces that adapter’s IPv4 DNS and keeps the change even if a later step fails. Arrange a stable lease separately. Proxmate does not change the router or configure DHCP.

Discover scripts and input contracts with `GET /api/manage/tasks`. The optional `editable_tasks[].example_id` identifies an exact starter source match for display. A receiving dashboard runs the embedded bytes, independently of its library. For a JSON example see [the agent guide](llms.txt). For operator steps see [Windows domain lab](/help#domain-lab).

## Practice company tasks

The **Small business** and **Practice directory** blueprints use these version 1 built-ins. Discover them in `GET /api/simple/labs/features` under `tasks`. They require new Windows Server ISO guests. Use each role at most once, on its own VM. Review and approve the sensitive steps before deployment.

- `windows-practice-directory` follows `windows-domain-controller` on the new forest root. Choose `company` (default Pinebrook Works, 1–48 characters, beginning with a letter or digit and allowing letters, digits, spaces, dots, & and hyphens) and `employees` (string choice 10, 25, 50 or 100, default 50). It creates disabled fictional users, five department OUs and global groups under **Proxmate Practice**, and a screen saver policy linked only to that OU. Set an individual password before enabling a user.
- `windows-practice-shares` follows a domain join and installation of `FS-FileServer`. It creates five team shares and sample files with department permissions. The controller assigns the corresponding share as each user’s H: home drive using the file server’s reviewed name.
- `windows-practice-intranet` follows a domain join and installation of `Web-Server`. It publishes an IIS home page for the reviewed company. Both member roles must depend directly on the seeded controller in the same domain. Inspection reports `required_dns`. The controller is selected automatically for member DNS and a different binding is rejected.

The practice desktop is another Windows Server member with Desktop Experience. Joining a member requires a permitted domain account. The disabled sample users cannot perform that join.

The dashboard can collect a single fresh join password for multiple new members with the same join account, shared domain input and single matching controller selected for DNS. The operator opts in for the named members at setup. Each member still receives its own prompt value under `secrets.<key>.inputs`. The pack cannot select this option. It never supplies a login, recovery password or default secret.

## Review and execution

1. On **Labs → Create lab**, define new machines or use an existing VM as a starting point. Assign each a key, an OS, an install source and its ordered library tasks. Set prerequisites under **Settings & order → Starts after**. Use **Scripts → Add script** to select and order tasks. Saving captures the chosen custom scripts and their inputs. Password-typed inputs become deployment prompts.
2. **Save lab** stores the definition on this dashboard. **Save & set up** also opens local setup. Neither action creates guests. A ZIP is only needed for transfer. Other ways to start include importing a hand-written ZIP or exporting one or more reviewed builds. Saved and imported packs share the same portable format and deployment workflow.
3. Map the machines to the selected Proxmox server. Discover available node, storage, bridge and source options. Inspect Windows editions. Matching ISO definitions can share a location, installer and edition in the dashboard. Each role still gets its own binding and separate login choice. Supply credentials, any required prompts and a fresh destination name where needed.
4. Review the entire lab. Proxmate uses the guided planner for each machine and freezes the resulting plans. Confirm that review once to create a durable lab run. Repeating the confirmation returns the same run. A new deployment requires a new review.
5. Follow the run and its individual build jobs in the dashboard. A failed or interrupted prerequisite blocks unstarted dependents. Inspect partial machines before deciding how to recover. V1 creates new guests and records the jobs that belong to each deployment. Updating, adopting or deleting existing machines is outside this format.

## Local network settings

Neither ZIP version carries a placement, static address, host route, SDN approval or deployment-specific Remote Desktop override. Choose these in **Set up lab**. The optional `bindings.<key>.rdp` boolean overrides the pack choice for a new Windows guest. Inspect the resulting desktop and management settings. Use `GET /api/simple/options` for destination choices and `POST /api/simple/labs/plan` for the review.

- Omit `network` or use `{"mode":"existing"}` to keep each new role’s normal bridge and DHCP. Template builds and clones require normal placement. Existing machines keep their network in every mode.
- For one existing bridge, send `{"mode":"dedicated","bridge":"vmbr1"}` with the same bridge in all new bindings. This uses DHCP. For fixed addresses, also supply private IPv4 `subnet` in CIDR notation and `gateway`. Optional `first` starts the consecutive allocation, otherwise it starts ten addresses above the network address. Optional `dns` supplies initial IPv4 DNS. The member’s existing `dns_from` setting still applies during the join.
- For a new private switch, first `POST /api/simple/labs/network` with `node` on one Proxmox node with verified SSH and the SDN lock API. A single-member cluster is supported with quorum. A second configured node, including an offline peer, requires an existing bridge. Creating or removing the network reloads networking on the node. Check the suggested subnet, management source and next hop. Supply `mode` of `isolated`, `management` and `subnet` in the network object. Optional `first` works as above. The node gets the first usable address. Guests have only a management return route by default. With `internet:true`, outbound NAT may reach other LANs too. Configure firewall policy separately. External DNS is available only with outbound access.

Fixed addresses require fresh Windows ISO or Ubuntu cloud builds and a private /16 to /28. Ubuntu cloud requires outbound downloads and an IPv4 DNS server. Review `network.addresses` by key, the assigned bridge and any generated zone, route and gateway. Verify the proposed addresses are free and outside DHCP. Known overlaps are checked without scanning the LAN. For a private switch, arrange a route from the dashboard host or router via the reviewed node before deployment. No host or router route is added automatically.

Confirm any fixed address plan with `network_confirmed:true` in addition to the normal approvals. A private network job must succeed before machine jobs start. Inspect `network_status` and the `network_job` log if it fails. Check the node before acting on an uncertain result. After removing created machines, separately review removal with `POST /api/simple/labs/runs/{id}/network/plan` and `{}`. Within 30 minutes approve the empty network with `plan_id`, `confirmed:true` and `confirmation` equal to the exact switch name at `/network/run` on that deployment. Check the job and `network.removed_at`, then remove the manual route.

After a service restart, confirmed lab machines that have never started remain eligible to run when their prerequisites finish. A recorded guest-readiness wait can resume its checks. A machine interrupted during a provisioning mutation needs inspection and its dependent machines stay blocked.

**Existing VMs as blueprints.** Proxmate reads the selected guest's QEMU configuration. A matching stable identity and guided build record let it recover the recorded installation choices and setup tasks. You can keep or remove those tasks, edit public inputs and add scripts from the current library. A VM with only hardware metadata provides its CPU count, memory and an identifiable system disk size. You choose its OS and install source when they cannot be recovered. Disk contents, later in-guest changes and source credentials are outside the portable definition.

For a role that creates a machine, deployment can supply `secrets.<role>.build_credential_id` from the destination dashboard's build defaults. A saved Windows login satisfies the Administrator password prompt. A Linux default supplies the automation key and must match an explicitly required login name. Optional or required workstation keys and Linux sign-in passwords are separate. Credential IDs and key material stay outside exported manifests.

## Running tasks on existing VMs in version 2

In **Create lab**, choose **Run scripts on an existing VM** and select the specific tasks that should run. A portable existing role uses `os: linux` or `os: windows`, `source.kind: existing`, optional `source.hint` for the VM display name, and one or more tasks. Hardware, installer media, VM IDs and credentials are excluded from that role. Here is a complete example with an Ubuntu build followed by a task on an existing Linux guest.

```yaml
version: 2
name: Tools rollout
machines:
  tools01:
    os: ubuntu
    source: {kind: cloud}
  tools-admin:
    os: linux
    source: {kind: existing}
    after: [tools01]
    tasks:
      - run: linux-package
        version: 1
        with: {package: curl}
```

The destination operator selects the running guest by node and VM ID. Review checks its identity and presents its login, target and tasks. A saved connection supplies the login. A missing connection requires a compatible credential. In-place work has its own confirmation at deployment. The task job follows the Operations execution path and rechecks the reviewed target before executing. A deployment records this machine as an existing target. A different environment must bind the role to its own VM.

Saved builds made before portable snapshots were introduced can be exported from their original guided job if it retained the settings and scripts. Alternatively, open the saved build, review its current tasks, and export that review. To repeat a whole lab, open its saved import and review it with fresh destination names. Downloading a saved import returns the original ZIP, including comments in hand-written YAML.

## Inspect a deployment

Under **Labs → Deployments**, open **View deployment** for job progress and prerequisite failures. **Check machines** compares the deployment with the current Proxmox inventory. The historical creation record alone cannot identify the current occupant of a VM ID.

Use `POST /api/simple/labs/runs/{id}/inspect` with the selected server header and `{}` for the same read-only preview. New machines require the original server, deployment job, build record, node, VM ID and a matching identity with a concrete UUID. Existing-machine roles also require the reviewed name and disk configuration. A console link rechecks the running guest before opening it. A saved login time only applies to a matching identity and credential revision.

The cleanup preview lists stopped, matched new guests for manual review. It keeps existing guests, templates, unverified or busy machines, locked or protected guests and all credentials. No infrastructure changes are submitted. Checks remain local to the destination. They add no fields to either ZIP format and grant no approval to retry work or remove resources.

The bookmark `/#labs/runs/{id}` uses `POST /api/simple/labs/runs/{id}/workspace` with `{}` for live destinations. Match the server, run, machine key and job ID. A website URL is a relative browser link to a rechecked guest. Follow it without passing dashboard credentials to the guest.

## Resume a partial deployment

Read the deployment again after each recovery job. A role's effective status can follow a reviewed retry. Original logs stay accessible. Supply the selected server header for every review and confirmation.

1. For a role with `retry`, review `retry.job_id` and `retry.target` through `POST /api/simple/recovery/plan`. Check partial changes before repeating a started step. Approve only the listed remaining tasks via `POST /api/manage/run`. A role with `retry_setup` instead accepts `{"setup":"role-key"}` at `POST /api/simple/labs/runs/{id}/continue/plan` to finish setup on that same recorded VM.
2. Once `can_continue` appears, review `{}` at that continuation endpoint. Check the still-blocked roles, source jobs, prerequisites and checks. Completed roles are kept. Within 30 minutes approve either continuation review at `/continue/run` with `plan_id`, `confirmed:true`, `risk_confirmed:true`, plus `existing_confirmed:true` or `baseline_confirmed:true` whenever indicated. Reconfirmation returns the same deployment. Follow the new jobs and separate readiness result.
3. To stop instead, review `shutdown-partial` through maintenance. To remove only failed created machines, use `delete-partial` with `scope:"failed"`. Scope `"all"` includes successful created machines. Verify every action, shutdown and disk, then confirm deletion with the lab name and risk acknowledgement. Deletion ends continuation. Existing roles and roles without creation evidence are excluded.

## Test a running lab

Use the same readiness review and confirmation as the setup checks, with `{"mode":"experience"}` for the review. Inspect the machines, current addresses, saved login names and scenario list including each peer. Follow the `experience` job and results separately from `readiness`. A role’s `services` list records known domain, IIS and practice services from built-in tasks. These are available on demand even without automatic checks. A manual join helper alone is not evidence of membership. Tests use the verified connections of supported newly built working machines. They do not enable sample accounts, test an interactive employee sign-in or change a checkpoint. An optional walkthrough in the deployment explains how to try access as a Finance employee. Recheck stale reports after restoring or changing the lab.

## Start or shut down a deployment

Open **Labs → Deployments → View deployment** and choose **Start lab…**, **Restart…** or **Shut down lab…**. This is a separate review for a successful deployment that created at least one VM. It adds no settings to either pack version. Each version 2 existing-machine role is shown as untouched. Arrange any external prerequisites separately.

With the selected server header, POST `{"operation":"start"}`, `{"operation":"restart"}` or `{"operation":"shutdown"}` to `/api/simple/labs/runs/{id}/power/plan`. Startup uses the original dependency order and shutdown reverses that order. Restart shuts down only the previously running machines in reverse order and starts those same machines in dependency order. Confirm the intended deployment, server, names, nodes, VM IDs and actions. Already running or stopped machines that match the request are marked `unchanged`. A null review ID means nothing needs to change. A busy, moved, renamed, locked, protected, converted or unverifiable VM blocks the review.

Within 30 minutes, send `plan_id` and `confirmed:true` to `POST /api/simple/labs/runs/{id}/power/run`. Repeating the confirmation returns the same job. The worker rechecks the creation records, live identities, names, attached disks and reviewed power states before making changes and checks each target again at its turn. It waits for each Proxmox task and resulting power state. Shutdown requests allow 120 seconds per VM with no forced stop. Scripts never rerun. Verify applications and service readiness separately.

Poll the returned job URL and run **Check machines** again. A failure stops the sequence without undoing completed changes. An interrupted power operation never resumes automatically. Inspect the machines and obtain a fresh review to retry. Deployment progress continues to describe the original build and script jobs.

## Manage a deployment locally

These actions use the recorded deployment. They add no portable fields and grant no permissions to a pack. Machine ownership still requires the original creation job, node, VM ID and verified identity. Script-only roles remain excluded from all power, checkpoint, timer and removal actions.

- **Clone** and **Rebuild** start new deployments from the same saved definition. GET `/api/simple/labs/runs/{id}/setup` suggests local placement for created roles. Clone suggests distinct names. Rebuild keeps original names for review. No disks, passwords, script inputs containing secrets, existing targets or approvals carry over. Resolve collisions, check network isolation, choose any existing targets and supply new login choices. Follow the normal lab review and confirmation, including separate version 2 approval.
- GET `/api/simple/labs/runs/{id}/maintenance` for saved checkpoints and one-time timers. POST to its `/plan` route with `operation` and the relevant options. Use the selected server header. Review the ordered roles, storage effects and timing. Within 30 minutes POST `plan_id` and `confirmed:true` to `/run`. Dangerous operations also require `risk_confirmed:true` and the exact returned `confirmation`. Reusing the same accepted plan returns its job or timer.
- `checkpoint` accepts an optional `snapshot` name and `description`. It shuts down running guests, captures sequential disk and configuration snapshots while all are off, then resumes only the guests which were running. A partially captured set cannot be restored as a lab. Use the returned checkpoint list to select `checkpoint_id` for `reset-lab`, `restore-checkpoint` or `delete-checkpoint`. Offline restore requires a stopped lab and leaves it off. A verified rollback can advance the VM generation only after matching the stored snapshot, SMBIOS UUID, name and restored disks. Verify guest logins again. Check external services and replication manually.
- `reset-lab` preflights the entire set, gracefully stops running guests in reverse dependency order, restores every created guest and starts them all in dependency order, even guests that were off. It discards newer disk and configuration changes. Approve with the exact lab name. Existing script targets are untouched. No guest starts if a restore fails. Check Activity, verify logins and rerun the checks afterwards.
- `auto-shutdown` and `expire-lab` require `after_hours` from 1 to 8760. The latter permanently removes the reviewed VMs after graceful shutdown. Timers run once within a 15-minute start window and can be cancelled before queuing. `delete-lab` requires stopped machines. Deletion checks exact disk and snapshot lists, preserves shared credentials, definitions and backups and records each removal. The original build result is historical. A partial deletion needs a fresh review of the remaining guests.
- Inventory uses the same creation evidence. Removing a created VM through its own review retires its pending snapshot expiries, cancels pending lab timers and records that role as removed. Whole-lab checkpoints are retired when a member VM is removed. Removing one checkpoint snapshot through Inventory retires that set. Other VMs keep their individual snapshots. An individual VM rollback can invalidate lab identity. Use the coordinated workflow to restore the lab.
- A failure stops further changes. Inspect the job log and each VM before any retry. A checkpoint on the same storage cannot replace an independent backup.

## Implementation and acceptance plan

1. Define a strict versioned manifest, in-memory archive reader/writer and task resolver. Test round trips, unsupported versions, unsafe paths, size limits, secret handling and dependency cycles.
2. Add export from frozen guided sources and import inspection. Test that the receiving library can be empty and that changes to the original script cannot affect the archive.
3. Reuse the guided review and worker. Reserve distinct destinations, enqueue the reviewed jobs together and gate claims on prerequisite outcomes. Verify retry, failure, restart and host isolation.
4. Expose compose, inspect, map, review and run history in Create. Publish the HTTP contract and agent examples. Exercise the dashboard and API across the import/review boundary before deployment.

A lab can start with a saved guided build. **Edit a copy** reopens a stored pack with its embedded step definitions, ordered inputs and named prompts. Saving a changed definition gives it a new pack ID. The original ZIP remains downloadable.
