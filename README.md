<div align="center">

# 🌐 NetMonitor
### ระบบมอนิเตอร์เครือข่ายและตรวจสอบสถานะอุปกรณ์ภายในองค์กร

<p align="center">
  <a href="#-เกี่ยวกับระบบนี้">เกี่ยวกับระบบ</a> •
  <a href="#-ฟีเจอร์หลักที่ใช้งานบ่อย">ฟีเจอร์หลัก</a> •
  <a href="#-แผนผังการทำงานของระบบ">แผนผังการทำงาน</a> •
  <a href="#-วิธีติดตั้งและรันระบบ">วิธีติดตั้ง</a> •
  <a href="#-คู่มือเพิ่มเติม">คู่มือเพิ่มเติม</a>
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

## 📌 เกี่ยวกับระบบนี้

**NetMonitor** เป็นระบบเว็บแดชบอร์ดที่พัฒนาขึ้นเพื่อให้ทีม IT และผู้ดูแลเครือข่ายสามารถเช็กสถานะของ Switch, Firewall, Router, Server และอุปกรณ์ต่างๆ ในบริษัทได้จากหน้าจอเดียว โดยไม่ต้องคอยไล่รีโมตหรือเปิดหลายโปรแกรมพร้อมกัน

ตัวระบบเน้นความเบา ติดตั้งง่าย และดูแลรักษาง่าย ไม่ต้องตั้งเซิร์ฟเวอร์ฐานข้อมูลแยกอย่าง MySQL หรือ PostgreSQL เพราะเก็บค่าตั้งต้นและรายชื่ออุปกรณ์ไว้ในไฟล์ JSON (`data/db.json`) ที่มีระบบสำรองไฟล์ให้อัตโนมัติ ส่วนข้อมูลกราฟย้อนหลังจะใช้ **Prometheus** เป็นตัวเก็บข้อมูล

**สิ่งที่ระบบนี้ช่วยแก้ปัญหาในงานประจำวัน:**
- **รู้ทันทีเมื่ออุปกรณ์ดับหรือเน็ตช้า** — มีตารางไฟสถานะที่อัปเดตสดบนหน้าจอ ไม่ต้องกดรีเฟรชเอง
- **แยกดูตามโรงงานหรือ Site งานได้** — เวลาบริษัทมีหลายโรงงาน สามารถกดกรองดูเฉพาะโรงงานที่ต้องการ หรือเปิดหน้าสรุปรวม Switch ทุกโรงงานในตารางเดียวได้
- **ลดปัญหาแจ้งเตือนหลอก (False Alert)** — เวลาสวิตช์ตอบ SNMP ช้าชั่วคราวแต่ยัง Ping เจอ ระบบจะเช็กซ้ำให้ก่อน ไม่รีบเด้งแจ้งเตือนว่าสวิตช์ดับให้ตกใจ
- **ไล่สายแลนและพอร์ตเชื่อมต่อได้ง่ายขึ้น** — มีหน้า Topology Map ที่ดึงข้อมูลพอร์ตเชื่อมต่อจาก LLDP / CDP มาวาดเป็นผังให้เห็นว่าสวิตช์ตัวไหนต่อพอร์ตไหนอยู่

---

## ✨ ฟีเจอร์หลักที่ใช้งานบ่อย

| หมวดการทำงาน | รายละเอียด |
| :--- | :--- |
| 🖥️ **Dashboard & จอมอนิเตอร์กลาง (TV Mode)** | หน้าแรกสรุปทราฟฟิก WAN เข้า-ออก, อุปกรณ์ที่ใช้แบนด์วิดท์สูงสุด และตาราง **Active Device Status Matrix** ที่แสดงสถานะอุปกรณ์ทุกตัวเป็นช่องสี (เขียว/เหลือง/แดง) กดขยายเต็มจอขึ้นทีวีในห้อง IT หรือคัดลอกลิงก์แบบดูอย่างเดียวไปเปิดเครื่องอื่นได้ทันที |
| 🏭 **แบ่งหมวดหมู่ตามโรงงาน (Multi-Site)** | เพิ่มรายชื่อโรงงาน/Site งาน ตั้งรหัสย่อ สีป้ายกำกับ และผูกวง **IP Subnet / CIDR** ไว้ในหน้า Settings เวลาสแกนหรือเพิ่มอุปกรณ์ใหม่ ระบบจะจับคู่เข้าโรงงานให้อัตโนมัติ พร้อม Dropdown เลือกกรองดูข้อมูลเฉพาะโรงงานได้จากทุกหน้า |
| 🔀 **หน้ารวม Switch ทุกโรงงาน (All Switches)** | แท็บย่อยในหน้า Device Manager ที่รวบรวมเฉพาะ Switch จากทุกโรงงานมาแสดงค่าสำคัญในตารางเดียว (`CPU`, `RAM`, `อุณหภูมิ`, `PoE`, `Uptime`, `Ping`) กดจัดกลุ่มตามโรงงาน เรียงตามตัวที่มีปัญหา หรือ Export เป็นไฟล์ CSV ไปทำรายงานต่อได้ |
| 🗺️ **ผังโครงข่ายอัตโนมัติ (Topology Map)** | สั่งสแกนหาความเชื่อมโยงระหว่างพอร์ตของสวิตช์ผ่าน **LLDP, CDP และ MAC Table** เลือกมุมมองได้ทั้งแบบลำดับชั้น (Hierarchical), Force-Directed, Radar, 4-Tier Grid หรือลากจัดตำแหน่งเองแล้วบันทึกเก็บไว้ได้ |
| 🔔 **ระบบแจ้งเตือน (Smart Alert)** | แจ้งเตือนเมื่ออุปกรณ์ออฟไลน์, Ping สูง, CPU/RAM/อุณหภูมิเกินเกณฑ์ที่ตั้งไว้ หรือสวิตช์เพิ่งรีบูต รองรับการส่งแจ้งเตือนเข้า **LINE Messaging API**, **Webhook**, แจ้งเตือนบนเบราว์เซอร์ และเสียงเตือน |
| 🔐 **ระบบสิทธิ์และการสำรองข้อมูล** | แบ่งสิทธิ์ผู้ใช้เป็น `Admin` (ตั้งค่าระบบได้ทั้งหมด), `Editor` (เพิ่ม/แก้ไขอุปกรณ์ และรับทราบแจ้งเตือน) และ `Viewer` (ดูอย่างเดียว) โดยค่า SNMP Community จะถูกเก็บและซ่อนไว้ฝั่ง Backend เสมอ พร้อมระบบ Export/Restore ไฟล์ Backup |

---

## 🏗️ แผนผังการทำงานของระบบ

```mermaid
flowchart LR
    subgraph Network["🏭 อุปกรณ์ในแต่ละโรงงาน"]
        SW["Switches / Core Switches\n(Cisco, Aruba, HPE, Huawei, MikroTik)"]
        FW["Firewalls / Routers / Servers / NAS"]
    end

    subgraph Collectors["📡 ตัวเก็บข้อมูล (Exporters)"]
        BB["Blackbox Exporter (:9115)\nยิง Ping เช็กสถานะออนไลน์"]
        SE["SNMP Exporter (:9116)\nดึงค่า Traffic, CPU, RAM, PoE, LLDP/CDP"]
    end

    subgraph Core["⚙️ ระบบหลัก NetMonitor"]
        PROM["Prometheus (:9090)\nฐานข้อมูลเก็บค่าสถิติย้อนหลัง"]
        API["NetMonitor Backend (:5001)\nNode.js API • แจ้งเตือน • สร้างไฟล์ Target"]
        DB[("ไฟล์ฐานข้อมูล\n(data/db.json)")]
    end

    subgraph Client["🖥️ หน้าเว็บผู้ใช้งาน"]
        NGINX["Nginx (:80 / :443)"]
        UI["หน้าเว็บ React Dashboard\n(อัปเดตข้อมูลสดผ่าน SSE)"]
    end

    SW & FW <-->|"ICMP Ping"| BB
    SW & FW <-->|"SNMP v2c (UDP 161)"| SE
    BB & SE -->|"เก็บค่าทุก 15-60 วินาที"| PROM
    API -->|"อัปเดตรายชื่อ Target อัตโนมัติ"| PROM
    PROM -->|"ดึงข้อมูลกราฟและสถานะ"| API
    API <-->|"อ่าน/บันทึกข้อมูล"| DB
    API ==>|"ส่งข้อมูลสด (SSE)"| NGINX ==> UI
```

---

## ⚡ วิธีติดตั้งและรันระบบ

### 1. ติดตั้งบนเซิร์ฟเวอร์จริงด้วย Docker Compose (แนะนำ)

วิธีนี้สะดวกที่สุด เพราะ Docker จะรันทั้งหน้าเว็บ, Backend, Prometheus, Blackbox Exporter, SNMP Exporter และ Nginx ให้ครบในคำสั่งเดียว:

```bash
# 1. โคลนโปรเจกต์ลงเครื่องเซิร์ฟเวอร์
git clone <REPOSITORY_URL> /opt/netmonitor
cd /opt/netmonitor

# 2. คัดลอกไฟล์ตั้งค่า .env แล้วเปิดแก้ไขรหัสผ่านและค่า SNMP เริ่มต้น
cp .env.example .env

# 3. สั่งสร้างและรันระบบทั้งหมดในพื้นหลัง
docker compose up -d --build
```

หรือถ้ารันบน Linux สามารถใช้สคริปต์ติดตั้งอัตโนมัติ (ช่วยเช็กสเปกเครื่อง สิทธิ์โฟลเดอร์ และสุ่ม Secret Key ให้ครบ):
```bash
chmod +x deploy.sh
./deploy.sh
```

> 💡 **การเข้าใช้งาน:** เปิดเบราว์เซอร์ไปที่ `http://<IP-ของเซิร์ฟเวอร์>` (หรือ `http://localhost`) แล้วล็อกอินด้วยบัญชี Admin ที่ตั้งไว้ในไฟล์ `.env`

---

### 2. รันบนเครื่องตัวเองสำหรับแก้โค้ดหรือทดสอบ (Local Development)

```bash
# 1. ติดตั้งแพ็กเกจของทั้งฝั่งหน้าเว็บและฝั่ง Backend
npm install
cd server && npm install && cd ..

# 2. เปิด Terminal รัน Backend Server (พอร์ต 5001)
node server/server.js

# 3. เปิดอีก Terminal รันหน้าเว็บโหมด Dev (พอร์ต 5173)
npm run dev
```

---

## 🔌 พอร์ตของแต่ละเซอร์วิส

| เซอร์วิส | พอร์ต | หน้าที่ | การเข้าถึง |
| :--- | :---: | :--- | :--- |
| **Nginx** | `80` / `443` | ประตูหน้าหลักสำหรับเข้าหน้าเว็บและเชื่อมต่อ API / SSE | เปิดให้เครื่องในวงแลนเข้าถึง |
| **NetMonitor Backend** | `5001` | ตัวจัดการข้อมูลอุปกรณ์/โรงงาน, เช็กแจ้งเตือน และส่งข้อมูลสดขึ้นหน้าเว็บ | ภายในเครื่อง (`127.0.0.1`) |
| **Prometheus** | `9090` | เก็บข้อมูลสถิติย้อนหลังและดูแลสถานะการดึงข้อมูลของแต่ละ Target | ภายในเครื่อง (`127.0.0.1`) |
| **Blackbox Exporter** | `9115` | ตัวช่วยยิง ICMP Ping เช็กว่าอุปกรณ์ยังออนไลน์อยู่หรือไม่ | ภายในเครื่อง (`127.0.0.1`) |
| **SNMP Exporter** | `9116` | ตัวช่วยแปลงข้อมูล SNMP จากอุปกรณ์เครือข่ายให้ Prometheus อ่านได้ | ภายในเครื่อง (`127.0.0.1`) |
| **Grafana** *(ตัวเลือกเสริม)* | `3000` | สำหรับคนที่ต้องการสร้างกราฟ Dashboard แบบกำหนดเองเพิ่มเติม | ภายในเครื่อง (`127.0.0.1`) |

---

## 📡 การเลือก SNMP Module ให้ตรงกับอุปกรณ์

เวลาเพิ่มอุปกรณ์หรือสแกนวงแลน ระบบจะพยายามเดาและเลือก Module ให้ตามยี่ห้ออัตโนมัติ แต่ถ้าต้องการเลือกเอง สามารถดูเทียบจากตารางนี้ได้เลยครับ:

| ชื่อ Module | เหมาะกับอุปกรณ์รุ่นไหน | ข้อมูลที่ดึงมาแสดง |
| :--- | :--- | :--- |
| `if_mib` | สวิตช์หรือเราเตอร์ทั่วไปทุกยี่ห้อ (ค่ามาตรฐาน) | สถานะพอร์ต, ความเร็วทราฟฟิก 64-bit เข้า/ออก, ชื่อเครื่อง, LLDP/CDP |
| `cisco_switch` | สวิตช์และเราเตอร์ Cisco (Catalyst, IOS, IOS-XE, Nexus) | ทราฟฟิกพอร์ต, CPU, Memory, อุณหภูมิ, พัดลม, PSU, PoE, LLDP/CDP |
| `cisco_sb` | สวิตช์ Cisco Small Business (CBS350, C1200, C1300, SG300) | ทราฟฟิกพอร์ต, CPU/RAM ของตระกูล Small Business และ PoE |
| `aruba_switch` | สวิตช์ HPE / Aruba (ProCurve, ArubaOS-S เช่น 2530, 2930F) | ทราฟฟิกพอร์ต, CPU, Memory, เซนเซอร์เครื่อง และ LLDP/CDP |
| `huawei_switch` | สวิตช์ Huawei ตระกูล S-Series / CloudEngine | ทราฟฟิกพอร์ต, CPU, Memory และข้อมูลเพื่อนบ้าน LLDP |
| `mikrotik_router` | เราเตอร์และสวิตช์ MikroTik (RouterOS / RouterBOARD) | ทราฟฟิกพอร์ต, CPU Load, พื้นที่ความจำ และ LLDP |
| `host_resources` | เครื่องเซิร์ฟเวอร์ Linux และ Windows | เปอร์เซ็นต์ CPU, RAM, พื้นที่ดิสก์ และทราฟฟิกการ์ดแลน |
| `synology` | อุปกรณ์จัดเก็บข้อมูล Synology NAS | สุขภาพฮาร์ดดิสก์, อุณหภูมิ, CPU, RAM และทราฟฟิก |
| `apcups` | เครื่องสำรองไฟ APC Smart-UPS | เปอร์เซ็นต์แบตเตอรี่, โหลดไฟที่ใช้, แรงดันไฟ และเวลาสำรองไฟที่เหลือ |

> 💡 **ทิปการตั้งค่า SNMP Community:** สามารถตั้งค่า Community กลางของบริษัทได้ที่หน้า **Settings > Default SNMP Community** ส่วนอุปกรณ์ตัวไหนที่ใช้ค่านี้เหมือนกัน ให้เว้นช่อง *SNMP Community Override* ว่างไว้ได้เลย เวลาเปลี่ยนค่ากลางในอนาคต อุปกรณ์ทุกตัวจะอัปเดตตามให้อัตโนมัติ

---

## 📁 โครงสร้างโฟลเดอร์หลัก

โฟลเดอร์และไฟล์สำคัญที่ได้เปิดดูหรือแก้ไขบ่อยๆ มีดังนี้ครับ:

```text
network-monitor-react/
├── config/
│   ├── nginx/                 # ไฟล์คอนฟิก Nginx Reverse Proxy
│   ├── prometheus/            # คอนฟิกหลักของ Prometheus (prometheus.yml) และ Blackbox (blackbox.yml)
│   └── snmp_exporter/         # คอนฟิกโมดูลและ Auth Profile ของ SNMP Exporter (snmp.yml)
├── data/
│   ├── db.json                # ไฟล์เก็บข้อมูลทั้งหมดของระบบ (อุปกรณ์, โรงงาน/Site, ตั้งค่า, พิกัดผังเครือข่าย)
│   └── targets/               # โฟลเดอร์เก็บไฟล์ Target ที่ Backend สร้างให้ Prometheus อัตโนมัติ
├── server/
│   ├── server.js              # โค้ดหลักฝั่ง Backend API, ระบบดึงข้อมูล SNMP, ระบบแจ้งเตือน และ SSE
│   ├── scanner.js             # ระบบสแกนหาอุปกรณ์ในวงแลน
│   ├── snmpMapper.js          # ตัวแปลงยี่ห้อ/รุ่นอุปกรณ์ให้ตรงกับ SNMP Module และ Auth Profile
│   └── services/backup.js     # ระบบสำรองและกู้คืนข้อมูลฐานข้อมูล
├── src/
│   ├── components/
│   │   ├── dashboard/         # หน้า Dashboard และตาราง Active Device Status Matrix
│   │   ├── devices/           # หน้าจัดการอุปกรณ์, แท็บรวม Switch ทุกโรงงาน และป้ายชื่อ Site
│   │   ├── topology/          # หน้าผังเครือข่าย Topology Map
│   │   ├── alerts/            # หน้าดูรายการแจ้งเตือนสดและประวัติย้อนหลัง
│   │   ├── analytics/         # หน้าดูกราฟสถิติย้อนหลัง
│   │   ├── traffic/           # หน้าวิเคราะห์ทราฟฟิกและแบนด์วิดท์ WAN
│   │   ├── services/          # หน้าดูสุขภาพฮาร์ดแวร์ของอุปกรณ์ (CPU/RAM/Temp/PoE)
│   │   └── settings/          # หน้าตั้งค่าระบบ, จัดการรายชื่อโรงงาน/Site และตั้งเกณฑ์แจ้งเตือน
│   ├── context/               # จัดการ State กลางของหน้าเว็บ (Devices, Topology, Alerts, Settings, Auth)
│   └── services/              # ตัวเรียก API, คิวรี Prometheus และฟังก์ชันช่วยคำนวณวง Subnet/Site
├── tests/                     # ไฟล์สคริปต์สำหรับรันทดสอบระบบ
└── docker-compose.yml         # ไฟล์ตั้งค่าสำหรับรันระบบทั้งหมดด้วย Docker
```

---

## 🧪 คำสั่งทดสอบระบบ

เวลาแก้ไขโค้ดเสร็จแล้ว สามารถรันคำสั่งด้านล่างเพื่อเช็กว่าระบบยังทำงานได้ครบถ้วนปกติ:

```bash
# ทดสอบ Build หน้าเว็บสำหรับใช้งานจริง
npm run build

# ทดสอบระบบแบ่งหมวดหมู่โรงงาน (Multi-Site) และตัวช่วยแยกประเภท Switch
node tests/test_multi_site.cjs

# ทดสอบการตั้งค่าและการสืบทอดค่า Default SNMP Community
node tests/test_default_community.cjs

# ทดสอบการสร้างไฟล์ Target สำหรับ Prometheus
node tests/test_target_generator.cjs

# ทดสอบระบบแจ้งเตือนและการเก็บประวัติ Alert
node tests/test_alert_lifecycle.cjs

# ทดสอบระบบสิทธิ์ผู้ใช้งานและการป้องกันการยิงคิวรีถี่เกินกำหนด
node tests/test_phase5_query_security.cjs
```

---

## 📚 คู่มือเพิ่มเติม

หากต้องการดูวิธีตั้งค่าเชิงลึกหรือวิธีแก้ปัญหาเฉพาะจุด สามารถเปิดอ่านได้จากไฟล์คู่มือด้านล่างครับ:

| ไฟล์คู่มือ | เนื้อหาข้างใน | เหมาะสำหรับ |
| :--- | :--- | :--- |
| 🇹🇭 [**README.th.md**](README.th.md) | คู่มือการติดตั้ง การใช้งานจริง และวิธีแก้ปัญหาหน้างานแบบละเอียด (ภาษาไทย) | ผู้ดูแลระบบและทีม Network / IT |
| 🚀 [**INSTALLATION.md**](INSTALLATION.md) | ขั้นตอนการติดตั้งทั้งแบบ Docker, ติดตั้งลง Linux โดยตรง (systemd) และการเตรียมสเปกเครื่อง | วิศวกรระบบและผู้ติดตั้งเซิร์ฟเวอร์ |
| 🛠️ [**ADMIN_GUIDE.md**](ADMIN_GUIDE.md) | คู่มือผู้ดูแลระบบ การจัดการสิทธิ์ การสำรองข้อมูล และแนวทางตรวจสอบเมื่อเกิดปัญหา | ทีมดูแลระบบและ NOC |
| 💻 [**DEVELOPER_GUIDE.md**](DEVELOPER_GUIDE.md) | โครงสร้างโค้ด ลำดับการส่งข้อมูลในระบบ และแนวทางสำหรับคนที่ต้องการพัฒนาฟีเจอร์เพิ่ม | นักพัฒนาซอฟต์แวร์ |
| 📋 [**CHANGELOG.md**](CHANGELOG.md) | บันทึกประวัติการอัปเดตและสิ่งที่เพิ่มเข้ามาในแต่ละเวอร์ชัน | ผู้ใช้งานทุกคน |
| 🛡️ [**SECURITY.md**](SECURITY.md) | รายละเอียดการเข้ารหัสรหัสผ่าน การป้องกัน API และแนวทางด้านความปลอดภัย | ผู้ดูแลความปลอดภัยของระบบ |

---

## 📄 สัญญาอนุญาต (License)

ใช้งานและพัฒนาต่อยอดได้ภายใต้สัญญาอนุญาต **MIT License**
