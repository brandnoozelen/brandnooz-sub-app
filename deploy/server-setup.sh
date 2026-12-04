#!/bin/sh
# Grundeinrichtung des Hetzner-Servers (Ubuntu 26.04), einmalig als root:
#   ssh -i ~/.ssh/abo_hetzner root@<IP> 'sh -s' < deploy/server-setup.sh
# Danach: docs/DEPLOYMENT.md ab Schritt 3. Wiederholbar.
set -eu

DEPLOY_PUBKEY="${DEPLOY_PUBKEY:?DEPLOY_PUBKEY fehlt (Inhalt von ~/.ssh/abo_deploy.pub)}"
ADMIN_PUBKEY="${ADMIN_PUBKEY:?ADMIN_PUBKEY fehlt (Inhalt von ~/.ssh/abo_hetzner.pub)}"

export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get upgrade -yq
apt-get install -yq ca-certificates curl ufw fail2ban unattended-upgrades rsync
timedatectl set-timezone Europe/Berlin
dpkg-reconfigure -f noninteractive unattended-upgrades

# Docker aus dem offiziellen Paketquelle
if ! command -v docker >/dev/null; then
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" \
    > /etc/apt/sources.list.d/docker.list
  apt-get update -q
  apt-get install -yq docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
fi

# Benutzer: admin (Len, sudo) und deploy (GitHub Actions, nur Docker)
for u in admin deploy; do id "$u" >/dev/null 2>&1 || adduser --disabled-password --gecos "" "$u"; done
usermod -aG sudo,docker admin
usermod -aG docker deploy
echo "admin ALL=(ALL) NOPASSWD:ALL" > /etc/sudoers.d/90-admin && chmod 440 /etc/sudoers.d/90-admin
install -d -m 700 -o admin -g admin /home/admin/.ssh
install -d -m 700 -o deploy -g deploy /home/deploy/.ssh
echo "$ADMIN_PUBKEY" > /home/admin/.ssh/authorized_keys
echo "$DEPLOY_PUBKEY" > /home/deploy/.ssh/authorized_keys
chown admin:admin /home/admin/.ssh/authorized_keys; chown deploy:deploy /home/deploy/.ssh/authorized_keys
chmod 600 /home/*/.ssh/authorized_keys

install -d -m 750 -o deploy -g deploy /opt/shopify-abo

# SSH: kein root, keine Passwörter
cat > /etc/ssh/sshd_config.d/10-abo.conf <<'CONF'
PermitRootLogin no
PasswordAuthentication no
KbdInteractiveAuthentication no
CONF
systemctl reload ssh || systemctl reload sshd

# Firewall: nur 22, 80, 443 (zusätzlich zur Hetzner-Firewall)
ufw default deny incoming
ufw default allow outgoing
ufw allow 22/tcp
ufw allow 80/tcp
ufw allow 443
ufw --force enable
systemctl enable --now fail2ban

echo "Fertig. Ab jetzt: ssh -i ~/.ssh/abo_hetzner admin@<IP>"
