<div align="center">

# 🌐 NetMonitor Enterprise
### แพลตฟอร์มเฝ้าระวัง สังเกตการณ์ และบริหารจัดการเครือข่ายระดับองค์กร
*(Enterprise Network Observability, Multi-Site Telemetry & Topology Platform)*

<p align="center">
  <a href="#-ภาพรวมระบบ-system-overview">ภาพรวมระบบ</a> •
  <a href="#-ฟีเจอร์หลัก-core-capabilities">ฟีเจอร์หลัก</a> •
  <a href="#-สถาปัตยกรรมระบบ-system-architecture">สถาปัตยกรรม</a> •
  <a href="#-เริ่มต้นใช้งานด่วน-quick-start">เริ่มต้นใช้งาน</a> •
  <a href="#-คู่มือและเอกสารอ้างอิง-documentation">เอกสารคู่มือ</a>
</p>

<p align="center">
  <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/Node.js-20.x%20%7C%2022.x-339933?logo=node.js&logoColor=white" alt="Node.js"></a>
  <a href="https://react.dev/"><img src="https://img.shields.io/badge/React-19.x-61DAFB?logo=react&logoColor=black" alt="React"></a>
  <a href="https://vitejs.dev/"><img src="https://img.shields.io/badge/Vite-8.x-646CFF?logo=vite&logoColor=white" alt="Vite"></a>
  <a href="https://prometheus.io/"><img src="https://img.shields.io/badge/Prometheus-2.45+-E6522C?logo=prometheus&logoColor=white" alt="Prometheus"></a>
  <a href="https://www.docker.com/"><img src="https://img.shields.io/badge/Docker-Compose%20v2-2496ED?logo=docker&logoColor=white" alt="Docker"></a>
  <a href="https://nginx.org/"><img src="https://img.shields.io/badge/Nginx-1.25%20Alpine-009639?logo=nginx&logoColor=white" alt="Nginx"></a>
  <a href="https://opensource.org/licenses/MIT"><img src="https://img.shields.io/badge/License-MIT-yellow.svg" alt="License: MIT"></a>
</p>

</div>

---

## 📌 ภาพรวมระบบ (System Overview)

**NetMonitor Enterprise** คือระบบ Network Monitoring & Observability สำหรับศูนย์ปฏิบัติการเครือข่าย (**NOC**), โรงงานอุตสาหกรรมหลายสาขา (**Multi-Site / Multi-Factory**) และดาต้าเซ็นเตอร์ ออกแบบมาให้ **ติดตั้งง่าย รวดเร็ว ไม่พึ่งพาฐานข้อมูลภายนอกขนาดใหญ่** โดยรวมการทำงานสำคัญไว้ในหน้าจอเดียว:

- **ตรวจจับสถานะออนไลน์และ Ping Latency แบบ Real-Time** ผ่าน Blackbox ICMP Probe ร่วมกับระบบตรวจสอบซ้ำเพื่อป้องกันการแจ้งเตือนหลอก (*Anti-Flap False Offline Protection*)
- **ดึงข้อมูลสุขภาพอุปกรณ์เชิงลึกผ่าน SNMP** (CPU, Memory, Temperature, PoE Power, Fans, PSU, Uptime และ Bandwidth In/Out 64-bit)
- **บริหารจัดการแยกตามโรงงาน / Site งาน** พร้อมตัวกรองระดับ Global และหน้ารวมสถานะ Switch ทุกโรงงาน (**All Switches Overview**)
- **สร้างแผนที่โครงสร้างเครือข่ายอัตโนมัติ (Enterprise Topology Map)** จากโปรโตคอล LLDP, CDP, Bridge FDB และ Spanning Tree

---

## ✨ ฟีเจอร์หลัก (Core Capabilities)

| หมวดหมู่การทำงาน | รายละเอียดความสามารถ |
| :--- | :--- |
| 🖥️ **NOC Dashboard & TV Matrix** | แดชบอร์ดสรุปภาพรวมทราฟฟิก WAN, Top Talkers และตาราง **Active Device Status Matrix** ที่แสดงสถานะอุปกรณ์ทุกตัวเป็นเม็ดสีแบบเรียลไทม์ รองรับโหมดเต็มจอ (**TV Wallboard Mode / F11**) และลิงก์แชร์หน้าจอแบบดูอย่างเดียว |
| 🏭 **Multi-Site / Multi-Factory** | จัดหมวดหมู่อุปกรณ์แยกตาม **Site งาน / โรงงาน** ตั้งค่ารหัสย่อ สีป้ายกำกับ และวง **IP Subnet / CIDR** เพื่อจับคู่อุปกรณ์เข้ากับโรงงานอัตโนมัติขณะเพิ่มหรือสแกนเครือข่าย พร้อมระบบกรองข้อมูลตาม Site ทั่วทั้งระบบ |
| 🔀 **All Switches Overview** | แท็บศูนย์รวม Switch ทุกโรงงานในหน้า Device Manager แสดงการ์ดสรุปสุขภาพแยกตามโรงงาน พร้อมตาราง Telemetry ครบทุกค่า (`CPU`, `RAM`, `Temp`, `PoE`, `Uptime`, `Latency`) สลับมุมมอง Table / NOC Grid และ Export CSV ได้ทันที |
| 🗺️ **Interactive Topology Map** | ค้นหาความเชื่อมโยงระหว่างพอร์ตของอุปกรณ์อัตโนมัติผ่าน **LLDP / CDP / MAC Table** แสดงผลได้ทั้งแบบ **Hierarchical**, **Force-Directed**, **Radar**, **Free Drag** และ **4-Tier Grid** พร้อมแสดงสถานะสายเชื่อมโยง |
| 🔔 **Smart Alerting & Anti-Flap** | แจ้งเตือนอัตโนมัติเมื่ออุปกรณ์ออฟไลน์, Ping สูง, CPU/RAM/อุณหภูมิเกินเกณฑ์ หรืออุปกรณ์เพิ่งรีบูต มีกลไก **Direct ICMP Verification** ลดปัญหา False Alert และส่งแจ้งเตือนผ่าน **LINE Messaging API / Webhook** |
| 🔐 **Enterprise Security & RBAC** | แบ่งสิทธิ์ผู้ใช้งาน 3 ระดับ (**Admin**, **Editor**, **Viewer**), เข้ารหัสรหัสผ่านด้วย **PBKDF2 (SHA-512, 100,000 รอบ)**, ซ่อนค่า SNMP Community String บน Backend เสมอ และมีระบบสำรองข้อมูลพร้อมตรวจ **SHA-256 Checksum** |

---

## 🏗️ สถาปัตยกรรมระบบ (System Architecture)

```mermaid
flowchart LR
    subgraph Network["🏭 อุปกรณ์เครือข่ายตามโรงงาน (Multi-Site Network)"]
        SW["Switches / Core Switches\n(Cisco, Aruba, HPE, Huawei, MikroTik)"]
        FW["Firewalls / Routers / Servers / NAS"]
    end

    subgraph Collectors["📡 Telemetry Collectors"]
        BB["Blackbox Exporter (:9115)\nICMP Ping & Reachability"]
        SE["SNMP Exporter (:9116)\n64-bit Traffic, CPU, RAM, PoE, LLDP/CDP"]
    end

    subgraph Core["⚙️ NetMonitor Core Stack"]
        PROM["Prometheus TSDB (:9090)\nTime-Series Metrics & Targets"]
        API["NetMonitor Backend (:5001)\nNode.js API • SSE Push • Alert & Topology Engine"]
        DB[("Atomic JSON DB\n(data/db.json + .bak)")]
    end

    subgraph Client["🖥️ Web Interface"]
        NGINX["Nginx Reverse Proxy (:80 / :443)"]
        UI["React 19 NOC Dashboard\nReal-Time SSE Stream"]
    end

    SW & FW <-->|"ICMP Echo"| BB
    SW & FW <-->|"SNMP v2c (UDP 161)"| SE
    BB & SE -->|"Scrape 15s / 60s"| PROM
    API -->|"Auto-Sync Targets"| PROM
    PROM -->|"PromQL Telemetry"| API
    API <-->|"Atomic Read/Write"| DB
    API ==>|"Real-Time SSE Stream"| NGINX ==> UI
```

---

## ⚡ เริ่มต้นใช้งานด่วน (Quick Start)

### วิธีที่ 1: ติดตั้งด้วย Docker Compose (แนะนำสำหรับ Production)

รันชุดคำสั่งด้านล่างเพื่อเปิดใช้งานระบบทั้งหมด (Nginx, NetMonitor Backend/Frontend, Prometheus, Blackbox Exporter, SNMP Exporter และ Grafana):

```bash
# 1. ดึงซอร์สโค้ดและเข้าสู่โฟลเดอร์โปรเจกต์
git clone <REPOSITORY_URL> /opt/netmonitor
cd /opt/netmonitor

# 2. สร้างไฟล์ตั้งค่าสภาพแวดล้อม (.env)
cp .env.example .env
# แก้ไขไฟล์ .env เพื่อกำหนดรหัสผ่าน EMERGENCY_PASSWORD และ DEFAULT_SNMP_COMMUNITY

# 3. สร้างและเปิดใช้งาน Container ทั้งหมด
docker compose up -d --build
```

หรือใช้สคริปต์ติดตั้งอัตโนมัติพร้อมระบบตรวจสอบความพร้อมของเครื่อง (Pre-Flight & Healthcheck):
```bash
chmod +x deploy.sh
./deploy.sh
```

> 💡 **การเข้าใช้งาน:** เปิดเบราว์เซอร์ไปที่ `http://<Server-IP>` (หรือ `http://localhost`) แล้วเข้าสู่ระบบด้วยบัญชีผู้ดูแลระบบที่ตั้งไว้ใน `.env` (หรือตั้งค่าผ่านหน้า Setup Wizard ในการเปิดใช้งานครั้งแรก)

---

### วิธีที่ 2: รันโหมดพัฒนาและทดสอบบนเครื่อง (Local Development)

```bash
# 1. ติดตั้ง Dependencies ของ Frontend และ Backend
npm install
cd server && npm install && cd ..

# 2. รัน Backend API Server (พอร์ต 5001)
node server/server.js

# 3. เปิดอีก Terminal เพื่อรัน Frontend Dev Server (พอร์ต 5173)
npm run dev
```

---

## 🔌 พอร์ตและเซอร์วิสในระบบ (Service Ports)

| เซอร์วิส | พอร์ตมาตรฐาน | หน้าที่การทำงาน | การเปิดเข้าถึง |
| :--- | :---: | :--- | :--- |
| **Nginx Gateway** | `80` / `443` | ทางเข้าหลักสำหรับหน้าเว็บ Dashboard, REST API และ SSE Stream | เปิดให้ผู้ใช้งานเข้าถึง |
| **NetMonitor Backend** | `5001` | Node.js API, ระบบจัดการอุปกรณ์/Site, Alert Poller และ Topology Crawler | ภายในเครื่อง (`127.0.0.1`) |
| **Prometheus TSDB** | `9090` | ฐานข้อมูล Time-Series เก็บสถิติทราฟฟิกและสถานะอุปกรณ์ย้อนหลัง | ภายในเครื่อง (`127.0.0.1`) |
| **Blackbox Exporter** | `9115` | ตรวจสอบสถานะออนไลน์และวัดค่า Ping Latency ผ่าน ICMP | ภายในเครื่อง (`127.0.0.1`) |
| **SNMP Exporter** | `9116` | แปลงข้อมูล SNMP OIDs จากอุปกรณ์เครือข่ายเป็น Prometheus Metrics | ภายในเครื่อง (`127.0.0.1`) |
| **Grafana** *(Optional)* | `3000` | แดชบอร์ดวิเคราะห์กราฟขั้นสูงเชื่อมต่อกับข้อมูลจาก Prometheus | ภายในเครื่อง (`127.0.0.1`) |

---

## 📡 โปรไฟล์ SNMP ที่รองรับ (Supported SNMP Modules)

ระบบสามารถเลือกโปรไฟล์ SNMP ให้เหมาะกับยี่ห้อและรุ่นของอุปกรณ์โดยอัตโนมัติ (หรือกำหนดเองรายอุปกรณ์):

| SNMP Module | อุปกรณ์ที่รองรับ | ข้อมูลที่ดึง (Metrics) |
| :--- | :--- | :--- |
| `if_mib` | อุปกรณ์เครือข่ายมาตรฐานทุกยี่ห้อ (RFC 2863) | สถานะพอร์ต, ทราฟฟิก 64-bit In/Out, ข้อมูลพื้นฐานและ LLDP/CDP |
| `cisco_switch` | Cisco Catalyst / IOS / IOS-XE / Nexus | ทราฟฟิกพอร์ต, CPU 5m, Memory Pool, อุณหภูมิ, พัดลม, PSU, PoE, LLDP/CDP |
| `cisco_sb` | Cisco Small Business (CBS350, C1200, C1300, SG300/500) | ทราฟฟิกพอร์ต, Radlan CPU/Memory, PoE และโครงสร้างพอร์ต |
| `aruba_switch` | HPE / Aruba ProCurve & ArubaOS-S (2530, 2930F, 5400R) | ทราฟฟิกพอร์ต, CPU, Memory, เซนเซอร์ฮาร์ดแวร์ และ LLDP/CDP |
| `huawei_switch` | Huawei VRP S-Series / CloudEngine (S5700, S6700) | ทราฟฟิกพอร์ต, CPU, Memory และข้อมูลเพื่อนบ้าน LLDP |
| `mikrotik_router` | MikroTik RouterOS / RouterBOARD (CCR, CRS) | ทราฟฟิกพอร์ต, CPU Load, พื้นที่จัดเก็บข้อมูล และ LLDP |
| `host_resources` | เซิร์ฟเวอร์ Linux และ Windows (RFC 2790) | CPU Utilization, RAM/Storage Usage และทราฟฟิกการ์ดแลน |
| `synology` | อุปกรณ์จัดเก็บข้อมูล Synology NAS | สถานะดิสก์, อุณหภูมิ, CPU, Memory และทราฟฟิกเครือข่าย |
| `apcups` | เครื่องสำรองไฟ APC Smart-UPS | ระดับแบตเตอรี่, โหลดไฟฟ้า, แรงดันไฟ และเวลาสำรองไฟที่เหลือ |

---

## 📁 โครงสร้างโปรเจกต์ (Project Structure)

```text
network-monitor-react/
├── config/
│   ├── nginx/                 # ไฟล์ตั้งค่า Nginx Reverse Proxy (รองรับ SSE & SSL)
│   ├── prometheus/            # ไฟล์ตั้งค่า Prometheus (prometheus.yml) และ Blackbox (blackbox.yml)
│   └── snmp_exporter/         # โปรไฟล์โมดูล SNMP Exporter (snmp.yml)
├── data/
│   ├── db.json                # ฐานข้อมูลหลักแบบ Atomic JSON (อุปกรณ์, Site, ตั้งค่า, Topology, Alerts)
│   └── targets/               # ไฟล์ Target ที่ระบบสร้างให้ Prometheus อัตโนมัติ (blackbox/ & snmp/)
├── server/
│   ├── server.js              # Backend API Server, SSE Engine, Alert Poller & Target Generator
│   ├── scanner.js             # ระบบสแกนค้นหาอุปกรณ์ในวงแลนความเร็วสูง (ICMP + TCP + SNMP)
│   ├── snmpMapper.js          # ตัวจับคู่ Vendor/Model กับ SNMP Module และ Auth Profile
│   └── services/backup.js     # ระบบสำรองและกู้คืนฐานข้อมูลพร้อมตรวจสอบ SHA-256 Checksum
├── src/
│   ├── components/
│   │   ├── dashboard/         # หน้า NOC Dashboard และ Active Device Status Matrix (TV Mode)
│   │   ├── devices/           # หน้าจัดการอุปกรณ์, แท็บรวม Switch ทุกโรงงาน (All Switches) และป้าย Site
│   │   ├── topology/          # หน้าผังโครงสร้างเครือข่าย (Interactive Canvas & 4-Tier Grid)
│   │   ├── alerts/            # หน้าแจ้งเตือนสดและประวัติการแจ้งเตือนย้อนหลัง
│   │   ├── analytics/         # หน้าวิเคราะห์ข้อมูลสถิติย้อนหลัง (Historical Analytics)
│   │   ├── traffic/           # หน้าวิเคราะห์ทราฟฟิกและแบนด์วิดท์ WAN เชิงลึก
│   │   ├── services/          # หน้าตรวจสอบสุขภาพฮาร์ดแวร์และทรัพยากรของอุปกรณ์
│   │   └── settings/          # หน้าตั้งค่าระบบ, จัดการรายชื่อ Site/โรงงาน และเกณฑ์การแจ้งเตือน
│   ├── context/               # React Context (Devices & Sites, Topology, Alerts, Settings, Auth)
│   └── services/              # API Client, Prometheus PromQL Service, Site & Device Utilities
├── tests/                     # ชุดทดสอบอัตโนมัติ (Unit, Integration & Security Regression Suites)
└── docker-compose.yml         # ไฟล์ Orchestration สำหรับรันระบบแบบ Turn-key Production
```

---

## 🧪 การตรวจสอบและรันชุดทดสอบ (Verification & Testing)

สามารถตรวจสอบความสมบูรณ์ของโค้ดและการทำงานของระบบด้วยคำสั่งต่อไปนี้:

```bash
# คอมไพล์และตรวจสอบ Production Build ของ Frontend
npm run build

# รันชุดทดสอบระบบจัดการหลายโรงงาน (Multi-Site & All Switches)
node tests/test_multi_site.cjs

# รันชุดทดสอบระบบสืบทอดค่า Default SNMP Community และ Auth Profiles
node tests/test_default_community.cjs

# รันชุดทดสอบการสร้างไฟล์ Prometheus Targets
node tests/test_target_generator.cjs

# รันชุดทดสอบวงจรชีวิตระบบแจ้งเตือน (Alert Lifecycle)
node tests/test_alert_lifecycle.cjs

# รันชุดทดสอบความปลอดภัย RBAC และ PromQL Rate Limiter
node tests/test_phase5_query_security.cjs
```

---

## 📚 คู่มือและเอกสารอ้างอิง (Documentation)

เอกสารคู่มือเชิงลึกแบ่งตามบทบาทหน้าที่ของผู้ใช้งาน:

| เอกสารคู่มือ | รายละเอียดเนื้อหา | กลุ่มเป้าหมาย |
| :--- | :--- | :--- |
| 🇹🇭 [**คู่มือภาษาไทยฉบับสมบูรณ์ (README.th.md)**](README.th.md) | คู่มือการติดตั้ง การตั้งค่า การใช้งานจริง และแนวทางแก้ไขปัญหาฉบับภาษาไทย | ผู้ดูแลระบบและวิศวกรเครือข่าย |
| 🚀 [**Installation & Deployment Guide**](INSTALLATION.md) | ขั้นตอนการติดตั้งแบบ Docker Compose, Native Linux (systemd), Nginx และตารางคำนวณสเปกเครื่อง | System & Network Engineers |
| 🛠️ [**Administrator & Troubleshooting Guide**](ADMIN_GUIDE.md) | คู่มือผู้ดูแลระบบ การตั้งค่า RBAC, การสำรอง/กู้คืนข้อมูล และวิธีแก้ปัญหาหน้างาน | NOC, DevOps & IT Operations |
| 💻 [**Developer & Architecture Guide**](DEVELOPER_GUIDE.md) | สถาปัตยกรรมโค้ด โครงสร้างข้อมูล Data Pipeline และแนวทางการพัฒนาต่อยอด | นักพัฒนาและสถาปนิกซอฟต์แวร์ |
| 📋 [**Changelog & Release Notes**](CHANGELOG.md) | ประวัติการอัปเดตเวอร์ชันและรายการปรับปรุงความสามารถของระบบ | ผู้เกี่ยวข้องทุกฝ่าย |
| 🛡️ [**Security Policy**](SECURITY.md) | มาตรฐานความปลอดภัย การเข้ารหัส การจำกัดสิทธิ์ และแนวทางป้องกันช่องโหว่ | ทีมความปลอดภัยและผู้ตรวจสอบระบบ |

---

## 📄 สัญญาอนุญาต (License)

โปรเจกต์นี้อนุญาตให้ใช้งานภายใต้สัญญาอนุญาต **MIT License**
