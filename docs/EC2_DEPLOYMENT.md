# AWS EC2 deployment

The deployment uses three Ubuntu Server 24.04 LTS `t3.micro` instances
in US East (Ohio), `us-east-2`.

| Instance | Role | Services |
| --- | --- | --- |
| `Server` | Flask API, SQLite database, and dashboard | `monitor-api`, `monitor-dashboard` |
| `vm1` | Monitored VM | `collector` |
| `vm2` | Monitored VM | `collector` |

The server security group allows SSH on TCP 22 from approved IPv4
addresses and API traffic on TCP 5000 from the collector security group.
The dashboard listens on server loopback port 8000.

## View the dashboard

After a teammate has been granted SSH access, they can run this from
their own computer. Replace `TEAM_KEY.pem` and `SERVER_PUBLIC_DNS` with
their SSH key path and the server's current public DNS name.

```bash
ssh -N -o ExitOnForwardFailure=yes -i TEAM_KEY.pem \
  -L 127.0.0.1:8000:127.0.0.1:8000 \
  -L 127.0.0.1:5000:127.0.0.1:5000 \
  ubuntu@SERVER_PUBLIC_DNS
```

Leave the tunnel open and visit http://127.0.0.1:8000.

## Add another monitored VM

1. Launch an Ubuntu EC2 instance in the same VPC and attach the existing
   collector security group.
2. SSH in and install the collector dependencies.

   ```bash
   sudo apt-get update &&
   sudo apt-get install -y git python3-venv &&
   git clone https://github.com/HeadOfAccounts/cloud-monitoring-dashboard.git &&
   cd cloud-monitoring-dashboard &&
   python3 -m venv venv &&
   venv/bin/pip install psutil requests
   ```

3. Copy the configuration of `/etc/systemd/system/collector.service`
   from an existing collector. Set `VM_ID` to a unique name and set
   `API_URL` to `http://SERVER_PRIVATE_IP:5000`, using the server's
   private IPv4 address.
4. Enable the service and verify that it sends a reading.

   ```bash
   sudo systemctl daemon-reload &&
   sudo systemctl enable --now collector &&
   sudo journalctl -u collector -n 15 --no-pager
   ```

   Look for an HTTP `201` response. On `Server`, run
   `curl -fsS http://127.0.0.1:5000/vms` and confirm the new VM ID
   appears with a current timestamp. Confirm it appears on the dashboard.

## Deployment verification

Both `vm1` and `vm2` returned HTTP `201` from their collector services.
The API listed fresh CPU, memory, disk, and uptime readings for both VMs.
The dashboard displayed both VMs after switching to its systemd service.
