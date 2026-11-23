# NetMonitor

ระบบมอนิเตอร์เครือข่ายและสถานะอุปกรณ์ภายในองค์กร ใช้สำหรับติดตามสถานะออนไลน์ (ICMP Ping), ปริมาณทราฟฟิกเข้า-ออก, สุขภาพของอุปกรณ์เครือข่าย (CPU, RAM, อุณหภูมิ, PoE, พัดลม, PSU) และผังการเชื่อมต่อระหว่างสวิตช์ (Topology Map) โดยรองรับการแบ่งหมวดหมู่อุปกรณ์แยกตามโรงงานหรือ Site งาน

---

## ระบบนี้ทำอะไรได้บ้าง

- **Dashboard และตารางสถานะอุปกรณ์ (Status Matrix)**  
  ดูภาพรวมอุปกรณ์ทั้งหมดในหน้าเดียว แสดงสถานะออนไลน์/ออฟไลน์เป็นตารางสีที่อัปเดตอัตโนมัติโดยไม่ต้องรีเฟรชหน้าเว็บ รองรับการเปิดเต็มหน้าจอสำหรับขึ้นจอมอนิเตอร์กลาง (TV Mode / F11) และสร้างลิงก์แชร์หน้าจอแบบดูอย่างเดียวได้
- **แยกหมวดหมู่ตามโรงงาน / Site งาน**  
  เพิ่มรายชื่อโรงงาน รหัสย่อ สีประจำโรงงาน และกำหนดวง IP Subnet / CIDR ในหน้า Settings เพื่อให้ระบบจับคู่อุปกรณ์เข้ากับโรงงานให้อัตโนมัติตอนเพิ่มหรือสแกน IP พร้อมตัวกรองเลือกดูข้อมูลเฉพาะโรงงานได้จากทุกหน้า
- **หน้ารวม Switch ทุกโรงงาน (All Switches Overview)**  
  ดูสถานะและค่าทรัพยากรของ Switch ทุกตัวจากทุกโรงงานรวมกันในตารางเดียว (`CPU`, `Memory`, `Temp`, `PoE`, `Uptime`, `Ping`) จัดกลุ่มตามโรงงาน เรียงลำดับตามความผิดปกติ และส่งออกเป็นไฟล์ CSV ได้
- **ผังโครงสร้างเครือข่าย (Topology Map)**  
  ดึงข้อมูลการเชื่อมต่อระหว่างพอร์ตของสวิตช์อัตโนมัติผ่าน LLDP, CDP และ MAC Address Table เลือกจัดวางผังได้หลายรูปแบบหรือลากจัดตำแหน่งเองแล้วบันทึกพิกัดเก็บไว้ได้
- **ระบบแจ้งเตือนพร้อมกรองแจ้งเตือนหลอก (False Offline Protection)**  
  เมื่อผลการดึงข้อมูลขาดหาย ระบบจะยิง Ping ตรวจสอบซ้ำก่อนแจ้งเตือนว่าอุปกรณ์ดับ ช่วยลดปัญหาแจ้งเตือนค้างหรือกระพริบหลอก รองรับการส่งแจ้งเตือนผ่านหน้าเว็บ เสียงเตือน และ LINE / Webhook
- **ระบบสิทธิ์ผู้ใช้งานและการสำรองข้อมูล**  
  แบ่งสิทธิ์เป็น 3 ระดับ (`Admin`, `Editor`, `Viewer`) ซ่อนค่า SNMP Community String ไว้เฉพาะฝั่ง Backend และสามารถ Export / Restore ข้อมูลทั้งหมดของระบบเป็นไฟล์ JSON ได้

---

## โครงสร้างการทำงาน

ระบบประกอบด้วยเซอร์วิสหลักที่ทำงานร่วมกันดังนี้:

1. **Blackbox Exporter (`:9115`)** — ยิง ICMP Ping ไปยังอุปกรณ์เพื่อเช็กสถานะออนไลน์และวัดค่า Latency ทุก 15 วินาที
2. **SNMP Exporter (`:9116`)** — ดึงข้อมูลทราฟฟิกพอร์ต, CPU, RAM, อุณหภูมิ, PoE และข้อมูลเพื่อนบ้าน LLDP/CDP จากอุปกรณ์ผ่าน SNMP v2c (UDP 161)
3. **Prometheus (`:9090`)** — เก็บข้อมูลสถิติย้อนหลัง (Time-Series) โดยอ่านรายชื่ออุปกรณ์จากไฟล์ Target ที่ Backend สร้างให้อัตโนมัติ
4. **NetMonitor Backend (`:5001`)** — เซิร์ฟเวอร์ Node.js ทำหน้าที่จัดการข้อมูลอุปกรณ์/โรงงานใน `data/db.json`, สร้างไฟล์ Target ให้ Prometheus, ประมวลผลการแจ้งเตือน และส่งข้อมูลสดขึ้นหน้าเว็บผ่าน Server-Sent Events (SSE)
5. **Web Frontend & Nginx (`:80 / :443`)** — หน้าเว็บ React สำหรับผู้ใช้งานและผู้ดูแลระบบ

---

## การติดตั้งและรันระบบ

### 1. ติดตั้งสำหรับใช้งานจริงด้วย Docker Compose

```bash
# 1. ดึงโค้ดลงเซิร์ฟเวอร์
git clone <REPOSITORY_URL> /opt/netmonitor
cd /opt/netmonitor

# 2. สร้างไฟล์ .env จากไฟล์ตัวอย่าง แล้วแก้ไขรหัสผ่านและค่า SNMP เริ่มต้น
cp .env.example .env

# 3. สั่งสร้างและรัน Container ทั้งหมด
docker compose up -d --build
```

หรือรันผ่านสคริปต์ติดตั้งที่จะช่วยตรวจเช็กความพร้อมของเครื่องและสร้าง Secret Key ให้อัตโนมัติ:

```bash
chmod +x deploy.sh
./deploy.sh
```

เมื่อรันเสร็จแล้ว สามารถเปิดเข้าใช้งานผ่านเบราว์เซอร์ได้ที่ `http://<IP-ของเซิร์ฟเวอร์>`

---

### 2. รันบนเครื่องสำหรับพัฒนาหรือแก้ไขโค้ด (Local Development)

```bash
# ติดตั้งแพ็กเกจของ Frontend และ Backend
npm install
cd server && npm install && cd ..

# รัน Backend API (พอร์ต 5001)
node server/server.js

# เปิดอีก Terminal เพื่อรันหน้าเว็บโหมด Dev (พอร์ต 5173)
npm run dev
```

---

## พอร์ตที่ใช้งาน

| เซอร์วิส | พอร์ต | รายละเอียด |
| :--- | :---: | :--- |
| Nginx | `80`, `443` | หน้าเว็บหลักและ Reverse Proxy สำหรับเชื่อมต่อ API / SSE |
| NetMonitor Backend | `5001` | REST API, ระบบจัดการข้อมูลอุปกรณ์ และการส่งข้อมูลเรียลไทม์ |
| Prometheus | `9090` | ฐานข้อมูลเก็บค่าสถิติและสถานะการ Scrape ของแต่ละ Target |
| Blackbox Exporter | `9115` | ตัวตรวจสอบสถานะ ICMP Ping |
| SNMP Exporter | `9116` | ตัวดึงข้อมูล SNMP จากอุปกรณ์เครือข่าย |
| Grafana *(ถ้าเปิดใช้)* | `3000` | หน้าแสดงกราฟวิเคราะห์ข้อมูลเพิ่มเติมจาก Prometheus |

---

## การเลือก SNMP Module ตามชนิดอุปกรณ์

เวลาเพิ่มอุปกรณ์หรือสแกนเครือข่าย ระบบจะเลือกโปรไฟล์ SNMP ให้อัตโนมัติตามยี่ห้อ หรือสามารถเลือกเองให้ตรงกับอุปกรณ์ได้ตามตารางนี้:

| ชื่อ Module | อุปกรณ์ที่เหมาะสม | ข้อมูลที่ได้ |
| :--- | :--- | :--- |
| `if_mib` | อุปกรณ์เครือข่ายทั่วไปทุกยี่ห้อ | สถานะพอร์ต, ทราฟฟิก In/Out 64-bit, ข้อมูลพื้นฐาน, LLDP/CDP |
| `cisco_switch` | Cisco Catalyst / IOS / IOS-XE / Nexus | ทราฟฟิก, CPU, Memory, อุณหภูมิ, พัดลม, PSU, PoE, LLDP/CDP |
| `cisco_sb` | Cisco Small Business (CBS350, C1200, C1300, SG300) | ทราฟฟิก, CPU/Memory ของตระกูล Small Business, PoE |
| `aruba_switch` | HPE / Aruba ProCurve และ ArubaOS-S (เช่น 2530, 2930F) | ทราฟฟิก, CPU, Memory, เซนเซอร์ตัวเครื่อง, LLDP/CDP |
| `huawei_switch` | Huawei S-Series / CloudEngine | ทราฟฟิก, CPU, Memory, LLDP |
| `mikrotik_router` | MikroTik RouterOS / RouterBOARD | ทราฟฟิก, CPU, พื้นที่จัดเก็บข้อมูล, LLDP |
| `host_resources` | เซิร์ฟเวอร์ Linux และ Windows | CPU, RAM, พื้นที่ดิสก์ และทราฟฟิกการ์ดแลน |
| `synology` | Synology NAS | สถานะฮาร์ดดิสก์, อุณหภูมิ, CPU, RAM, ทราฟฟิก |
| `apcups` | เครื่องสำรองไฟ APC UPS | แบตเตอรี่คงเหลือ, โหลดไฟ, แรงดันไฟฟ้า, เวลาสำรองไฟ |

> **หมายเหตุเรื่อง SNMP Community:** ค่าเริ่มต้นสามารถตั้งได้ที่เมนู **Settings > Default SNMP Community** ส่วนในหน้าแก้ไขอุปกรณ์รายตัว หากเว้นช่อง *SNMP Community Override* ว่างไว้ อุปกรณ์ตัวนั้นจะใช้ค่า Default ของระบบโดยอัตโนมัติ

---

## โครงสร้างโฟลเดอร์สำคัญ

```text
network-monitor-react/
├── config/
│   ├── nginx/                 # ตั้งค่า Nginx Reverse Proxy
│   ├── prometheus/            # ตั้งค่า Prometheus (prometheus.yml) และ Blackbox (blackbox.yml)
│   └── snmp_exporter/         # ตั้งค่าโมดูลและ Auth Profile ของ SNMP Exporter (snmp.yml)
├── data/
│   ├── db.json                # ไฟล์ข้อมูลหลัก (รายชื่ออุปกรณ์, Site งาน, การตั้งค่า, พิกัด Topology)
│   └── targets/               # ไฟล์ Target ที่ระบบสร้างให้ Prometheus อัตโนมัติ (blackbox/ และ snmp/)
├── server/
│   ├── server.js              # โค้ดหลักฝั่ง Backend API, ตัวดึงข้อมูล SNMP/Alert และตัวสร้างไฟล์ Target
│   ├── scanner.js             # ระบบสแกนค้นหาอุปกรณ์ในวงแลน
│   └── snmpMapper.js          # ลอจิกจับคู่ยี่ห้ออุปกรณ์กับ SNMP Module และ Auth Profile
├── src/
│   ├── components/            # หน้าจอแต่ละส่วนของเว็บ (Dashboard, Devices, Topology, Alerts, Settings)
│   ├── context/               # จัดการ State กลางของแอป (Devices/Sites, Topology, Alerts, Settings, Auth)
│   └── services/              # ตัวเชื่อมต่อ API, PromQL และฟังก์ชันจัดการ Site / Subnet
├── tests/                     # ไฟล์ทดสอบการทำงานของระบบ
└── docker-compose.yml         # ไฟล์รันระบบทั้งหมดผ่าน Docker
```

---

## คำสั่งตรวจสอบและรันเทสต์

```bash
# ทดสอบ Build หน้าเว็บสำหรับใช้งานจริง
npm run build

# ทดสอบระบบจัดการ Site งาน และการแยกหมวดหมู่โรงงาน
node tests/test_multi_site.cjs

# ทดสอบการตั้งค่าและสืบทอดค่า Default SNMP Community
node tests/test_default_community.cjs

# ทดสอบการสร้างไฟล์ Target ของ Prometheus
node tests/test_target_generator.cjs

# ทดสอบระบบแจ้งเตือนและการบันทึกประวัติ Alert
node tests/test_alert_lifecycle.cjs

# ทดสอบระบบสิทธิ์และการจำกัดอัตราการคิวรี PromQL
node tests/test_phase5_query_security.cjs
```

---

## เอกสารเพิ่มเติม

- [คู่มือการติดตั้งและใช้งานฉบับเต็ม (ภาษาไทย)](README.th.md)
- [คู่มือการติดตั้งและเตรียมเซิร์ฟเวอร์ (INSTALLATION.md)](INSTALLATION.md)
- [คู่มือผู้ดูแลระบบและการแก้ปัญหา (ADMIN_GUIDE.md)](ADMIN_GUIDE.md)
- [คู่มือโครงสร้างโค้ดสำหรับนักพัฒนา (DEVELOPER_GUIDE.md)](DEVELOPER_GUIDE.md)
- [ประวัติการอัปเดตระบบ (CHANGELOG.md)](CHANGELOG.md)
- [นโยบายความปลอดภัย (SECURITY.md)](SECURITY.md)

---

## License

MIT License
