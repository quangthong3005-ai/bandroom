# BandRoom

BandRoom là app dùng trên điện thoại cho các thành viên trong band, gồm setlist, sheet, metronome và backing track tách stems. Bản này đã chạy được, chưa phải bản mẫu.

- **Thành viên**: mở link một lần khi có mạng, *Thêm vào màn hình chính*, sau đó app dùng **offline**. Mỗi lần online app tự tải phần mới.
- **Admin (bạn)**: chạy `npm run admin` trên Mac để kéo thả sheet và stems, sắp xếp setlist, rồi bấm **Publish cho band**.

Không cần server hay database riêng và không tốn phí. App được host trên **GitHub Pages**.

---

## 1. Cài đặt lần đầu (~10 phút)

Cần cài **Node 18+** và **git** (macOS có sẵn `afconvert` để nén WAV sang AAC).

```bash
cd ~/Documents/Projects/bandroom
git init -b main && git add -A && git commit -m "BandRoom"
gh repo create bandroom --public --source . --push     # hoặc tạo repo trên github.com rồi git push
```

Trên GitHub, vào repo → **Settings → Pages → Source: GitHub Actions**. Workflow `.github/workflows/pages.yml` sẽ tự deploy thư mục `public/`.

Link gửi cho band: `https://<username>.github.io/bandroom/`

**Trên điện thoại thành viên:**
- iPhone: mở bằng Safari → nút Chia sẻ → **Thêm vào MH chính**
- Android: mở bằng Chrome → ⋮ → **Cài đặt ứng dụng**

Mở app lần đầu khi có Wi-Fi để app tải hết dữ liệu về máy. Trong **Cài đặt**, mỗi người chọn **"Phần tôi chơi"** để dùng nút *Tắt phần của tôi* (chơi minus-one).

## 2. Quy trình của admin

```bash
npm run admin        # mở http://localhost:5174
```

**Bài hát → + Thêm**
- Điền tone, BPM, nhịp, "Phách 1 lúc (giây)" (thời điểm phách 1 trong file stems, để click khớp nhạc) và các marker đoạn (`0:16 Verse 1`…).
- **Sheet**: kéo thả PDF/PNG/JPG, dùng ◀ ▶ để sắp thứ tự.
- **Backing track & Count** (2 file mỗi bài): trong Logic, bounce **cùng một vùng** (cùng điểm bắt đầu) thành 2 file: bản mix backing ra FOH, và Count (đếm + click) cho in-ear. Nên xuất **WAV 24-bit**, cùng sample rate với card âm thanh (thường 48 kHz).
  - File gốc được giữ nguyên: không nén, không đổi sample rate. AIFF/CAF được đổi sang WAV cùng bit depth (Chrome không đọc AIFF), không mất chất lượng.
  - File nằm trong thư mục `media/` của project trên Mac, **không đưa lên GitHub**, nên một set dài bao nhiêu GB cũng được. Điện thoại thành viên không tải audio.
  - Admin tự kiểm tra: backing có ngắn hơn chart không, Count với Backing có cùng độ dài, cùng sample rate không, và sample rate của máy có khớp file không.
  - Bài cũ còn stems tập thì có nút **Xoá stems cũ**.

**Click/đếm trước intro**: nếu file backing có N ô click/count trước intro, chỉ cần điền **Click trước intro (ô)** = N, **không** tạo N ô trống trong chart. Chart vẫn bắt đầu từ ô 1 = đầu intro. App tự cộng N ô (theo tempo và nhịp của ô 1) vào "Ô 1 bắt đầu lúc", và tự tính lại khi bạn đổi BPM hoặc nhịp. Khi diễn: leader phát từ đầu file, máy thành viên hiện khung **ĐẾM VÀO · còn N ô**. Trong setlist, phần click này chạy **sau** đoạn nghỉ.

**Cấu trúc & hợp âm (theo ô nhịp)**
- Tạo các đoạn Intro / Verse / Chorus…, gõ hợp âm rồi Enter. Mỗi hợp âm mặc định dài **1 ô** theo nhịp bài: 4/4 là 4 phách, 3/4 là 3 phách.
- Chỉnh độ dài bằng −/+, hoặc gõ `Am:2` (2 phách). `%` = lặp hợp âm trước 1 ô.
- Có **ô lấy đà** (chọn số phách). Đoạn không ghi hợp âm thì nhập số ô.
- App tự tính đoạn nào từ ô mấy đến ô mấy và vào lúc mấy giây (dựa trên BPM và "Ô 1 bắt đầu lúc").
- **Nhập nhanh bằng chữ**: dán cả bài dạng `[Verse 1]` + `C G Am F`.
- **Xuất PDF hợp âm**.
- Nếu setlist đổi tone cho một buổi, chord chart tự dịch giọng theo tone đó.

**Nghe thử trong Admin**: nạp Backing + Count, M/S/volume. Thanh chạy trên chord chart cho biết nhạc đang ở ô nào. Nút **±10ms / Đặt = vị trí hiện tại** dùng để căn "Ô 1 bắt đầu lúc" cho khớp file.

**Định tuyến cổng ra** (trong Admin, tab Backing của bài, và trang Live của leader): bật lên, chọn card âm thanh, rồi chọn cổng cho từng track:
- Backing → ví dụ Out 1-2 (FOH) · Count → Out 3-4 (in-ear) · Click của app → "Theo Count" (dùng cho bài chưa có Count và cho đoạn nghỉ giữa bài).
- Có cổng stereo (1-2, 3-4…) và mono (1, 2, 3…). Nút **Thử** phát tiếng bíp ra đúng cổng đó để kiểm tra dây trước giờ diễn.
- Dùng **Chrome** trên Mac (Safari không chọn được card). Đặt card về cùng sample rate với file trong *Audio MIDI Setup*. Nếu không khớp, app sẽ báo.
- Đường tín hiệu ở gain 1.0: mẫu ra card giống hệt mẫu trong file (đã kiểm tra bit-exact với WAV 24-bit). Máy leader là đồng hồ gốc nên không bao giờ chỉnh tốc độ hay nhảy vị trí backing.

**🎼 Soạn bản nhạc** (trong mục Sheet & bản nhạc): trình soạn nhạc dùng phím tắt giống MuseScore.
- `N` bật/tắt chế độ nhập nốt, `A`–`G` nhập nốt, `⇧+chữ` thêm nốt vào hợp âm.
- `2`–`7` trường độ, `.` chấm dôi, `0` dấu lặng, `↑↓` nửa cung, `⌘↑↓` quãng 8, `T` dấu nối.
- `⌘K` ghi hợp âm, `⌘L` ghi lời, `⌘B` thêm ô, `Space` phát thử. Click lên khuông khi đang nhập nốt để đặt nốt theo cao độ.
- Có nhiều khuông (Sol / Fa / Đô / Piano 2 khuông), hoá biểu, ô lấy đà, staccato/accent/tenuto/fermata.
- Nút *Lấy hợp âm từ chord chart* điền sẵn hợp âm của bài vào bản nhạc.
- Xuất **MusicXML** (mở tiếp bằng MuseScore/Sibelius) và **In / PDF**.
- Chưa có: chùm ba (triplet), 2 bè trên cùng một khuông, khuông bộ gõ, nhập MusicXML từ ngoài vào.

**Setlist → + Thêm**: chọn ngày, giờ, địa điểm, ghi chú. Bấm bài ở cột phải để thêm, kéo ⋮⋮ để sắp xếp. Mỗi bài có thể đổi tone riêng cho buổi đó và có ghi chú riêng, ví dụ "nối liền bài sau". Thêm *đoạn nghỉ* nếu cần. Nút *Nhân bản* dùng để copy setlist cũ làm buổi mới.

**Publish cho band**: app chạy `git commit` + `git push`. Khoảng 1 phút sau GitHub Pages cập nhật. Thành viên nào mở app khi có mạng sẽ tự tải phần thay đổi; file không đổi thì không tải lại.

Thử nhanh trên điện thoại cùng Wi-Fi: dùng link `http://<IP-máy-Mac>:5174/app/` hiện trong terminal. Lưu ý chế độ offline chỉ hoạt động trên bản HTTPS (GitHub Pages), không hoạt động qua IP LAN.

## 3. Tính năng cho thành viên

| Màn hình | Có gì |
|---|---|
| Setlist | Buổi sắp diễn (đếm ngày) / đã diễn, tổng thời lượng, ghi chú buổi |
| Chế độ diễn | Toàn màn hình, nền đen, màn hình luôn sáng, vuốt/nút ‹ › để chuyển bài, hiện bài tiếp theo, ghi chú to, chạm cạnh phải để cuộn sheet, nút BPM bật click + chấm nháy theo nhịp, hỗ trợ pedal lật trang Bluetooth (phím ←/→/PageUp/PageDown) |
| Bài hát | Chord chart theo ô (đã dịch tone theo setlist), bản nhạc, sheet PDF/ảnh. **Thanh chạy** theo backing track hoặc theo metronome nhỏ trên trang sheet. Chạm vào một ô để tua tới đó. Có zoom, sheet nền tối, ghi chú cá nhân |
| Tập với stems | Waveform kéo để tua, nút nhảy đoạn theo marker, **lặp đoạn** (hoặc A–B), M/S/volume từng stem, click khớp BPM, đếm vào 1–2 ô, *Tắt phần của tôi*, mix được lưu riêng cho từng bài |
| Metronome | 30–300 BPM, tap tempo, giữ +/− để tăng giảm nhanh, 2/4…12/8, chia phách ♪ / triplet / 16th, nhấn phách 1 |
| Cài đặt | Đồng bộ + dung lượng, tắt tải stems (cho máy ít bộ nhớ), chế độ tiết kiệm RAM |

## 4. Live — cả band chạy chung một đồng hồ khi diễn

**Mở buổi diễn (Leader, trên Mac):** bấm đúp **BandRoom Admin.command** trong thư mục project, hoặc chạy `npm run admin`. Mở `http://localhost:5174/app/#/sync` → **Mở buổi diễn (online)** → chọn setlist. Phải mở đúng địa chỉ **localhost** trên Mac thì leader mới phát được Backing + Count gốc. Danh sách bài của leader hiện bài nào thiếu backing/count.
- Mac phát backing track **ra FOH** (không có click, không đếm vào).
- Trong trang bài có thanh **LEADER** với ▶ / ■ / ⏮ ⏭.

**Thành viên:** mở app như mọi khi → tab **Live** → nhập tên, bật/tắt **Tự tắt phần của tôi** → **Vào buổi diễn**. Không cần quét mã, không cần chung Wi-Fi.

**Cách hoạt động:**
- Các máy kết nối thẳng với nhau qua **WebRTC**. Internet (4G hoặc Wi-Fi có mạng) chỉ cần để các máy tìm thấy nhau. Việc này dùng máy chủ miễn phí `0.peerjs.com`, không cần tài khoản.
- Mỗi lệnh Phát được hẹn trước khoảng 1,5 giây cộng thời gian đếm vào. Đồng hồ của mọi máy được đồng bộ theo máy Leader. Trong lúc phát, các máy tự chỉnh tốc độ cực nhỏ để không bị trôi.
- **Mã buổi diễn** được Admin tự tạo (cột trái). Sau khi Publish, mã này nằm sẵn trong app của mọi người.


**Marker nhịp/tempo trong bài (bài đổi nhịp, đổi tempo):**
- Mỗi đoạn trong "Cấu trúc & hợp âm" có dòng **Marker**: chọn **Nhịp** (2/4 … 12/8) và/hoặc **BPM**. Thay đổi áp dụng từ đoạn đó trở đi.
- Khi nhập nhanh bằng chữ: `[Chorus 6/8 150bpm]`.
- BPM tính theo phách của nhịp. Ví dụ 6/8 và 7/8 thì BPM là của nốt móc đơn.
- Click khi tập, đếm vào, metronome nhỏ, thanh chạy, chord chart và bản nhạc đều đi theo marker.
- Đoạn nào hợp âm không đủ ô thì ô cuối thành **ô lẻ**, ví dụ một ô 2/4 chen giữa bài 4/4.

**Setlist dài, có đoạn nghỉ, chạy liền:**
- Trong Admin, **+ Thêm đoạn nghỉ** → nhập **số ô**, nhịp, BPM (mặc định theo bài sau), bật/tắt click. Để 0 ô nghĩa là nghỉ tự do, ví dụ MC nói.
- App hiện marker tempo của từng bài (VD `100 4/4 → ô 5: 150 6/8`) và đoạn nghỉ (VD `NGHỈ · 4 ô · 120 BPM 3/4`). Tổng thời lượng đã cộng cả đoạn nghỉ.
- Bật **Chạy liền setlist** (trong trang setlist hoặc nút "Chạy liền" trong bài), rồi bấm ▶ ở bài đầu:
  - Hết ô cuối của bài, khung vàng **ĐOẠN NGHỈ** hiện ra với số ô đang đếm, chấm phách, thời gian còn lại và bài tiếp theo.
  - Hết đoạn nghỉ, bài sau vào **đúng phách 1**, có backing track hoặc chỉ có click.
- Khi Live Sync, Leader bật Chạy liền rồi ▶ là cả band chạy liền theo.

**Dự phòng khi nơi diễn không có internet (mạng nội bộ):**
- Mac và điện thoại bắt chung router của band. Trên trang Live của Mac chọn **Mở buổi diễn qua mạng nội bộ**. Thành viên quét QR, hoặc bấm **"Không có internet? Vào qua Wi-Fi của band"** nếu bạn đã đặt **địa chỉ Mac (IP cố định)** trong Admin.
- Cách đặt IP cố định: trong trang quản lý router đặt *DHCP reservation* cho Mac, hoặc trên Mac vào Cài đặt → Wi-Fi → Chi tiết → TCP/IP → **Dùng DHCP với địa chỉ thủ công**.

**Lưu ý:**
- **Bắt buộc dùng tai nghe có dây.** Bluetooth trễ 150–300 ms nên không đồng bộ được.
- Kết nối online qua 4G thường lệch vài ms đến khoảng 20 ms, tuỳ mạng (ước tính). Một số nhà mạng chặn kết nối thẳng giữa các máy (NAT); khi đó máy đó không vào được, hãy dùng chế độ mạng nội bộ.
- Đo thử chế độ mạng nội bộ trên máy ảo: các máy lệch nhau **1–5 ms**. Nên chạy thử cả band trước buổi diễn.

**Bắt đầu buổi diễn (Leader)**: tab Live → mở buổi diễn → chọn setlist → bấm **▶ Bắt đầu buổi diễn**: cả band sang bài 1, cùng vào và chạy liền tới hết setlist. Nút ▶ cạnh từng bài: bắt đầu từ bài đó; chạm tên bài: đưa cả band tới bài đó nhưng chưa phát.

**Đếm vào khi tập (từng bài)**: trong Admin, ô **Đếm vào khi tập (ô)** là số ô mặc định khi thành viên tự tập bài đó. Trên điện thoại, thành viên đổi được ở khung metronome (nút **Đếm …**, bấm để đổi 0 → 1 → 2 → 4) hoặc trong mixer. Thay đổi chỉ lưu trên máy họ, không ảnh hưởng buổi diễn. Khi đổi về đúng số mặc định thì máy lại theo mặc định của Admin. Ô **Ô click có sẵn trong file** chỉ dùng khi chính file backing đã thu sẵn phần click trước intro.

**Đếm vào theo setlist (Leader)**: đếm vào thuộc về từng buổi diễn chứ không thuộc về bài. Trên trang Live, phía trên mỗi bài có dòng **＋ Thêm đếm vào**: chọn số ô, tempo (để trống = theo bài) và nhịp (để trống = theo bài). Ví dụ: 2 ô theo tempo bài 1 trước bài 1; 1 ô 3/4 ở 150 BPM giữa bài 1 và bài 2. App phát click đếm vào (ra cổng in-ear nếu bật định tuyến), máy thành viên hiện khung **ĐẾM VÀO**. Backing của bài **không bị ảnh hưởng**: ô 1 của bài vào đúng lúc đếm xong (đã đo trùng tới từng mẫu). Đuôi ngân của bài trước vẫn được giữ trong lúc đếm. Cài đặt này lưu trên máy leader.

**Thanh điều khiển khi diễn** (cuối trang bài, trên mọi máy): trạng thái **ĐANG DIỄN / ĐẾM VÀO / SẴN SÀNG / ĐANG DỪNG**, bài mấy/tổng, đoạn + ô đang chạy, thanh tiến độ của bài, bài tiếp theo (kèm nghỉ nếu có), số thành viên sẵn sàng. Leader có ▶/■ lớn, ⏮ ⏭ và nút ≡ về danh sách. Rời trang bài để xem danh sách thì band vẫn chạy; trên trang Live có nút "Đang diễn: … — mở trang bài". **Kết thúc** trên trang Live đưa mọi máy ra khỏi buổi diễn.

**Dừng và chọn ô (Leader)**: bấm ■ để dừng, cả band dừng và hiện **SẴN SÀNG · vào từ ô X**, tức ô đang dừng. Leader chạm vào ô khác trên chord chart thì cả band (kể cả backing track) chuyển tới ô đó. Bấm ▶: có đếm vào ít nhất 1 ô (click ra cổng in-ear nếu đã bật định tuyến, không ra FOH), rồi backing và metronome của mọi máy cùng vào đúng ô đã chọn. Khi đang phát thì không chọn ô được, phải dừng trước.

**Nối bài liền (không đoạn nghỉ)**: nếu khoảng nghỉ đã nằm sẵn trong phần đầu backing (click trước intro), không cần đặt đoạn nghỉ trong setlist. Bài sau được giải mã và hẹn giờ trước. Máy leader tính thời điểm bắt đầu bài sau theo đúng đồng hồ audio của bài trước, nên file bài sau vào **liền mẫu** với lúc hết chart bài trước: không hở, không chồng. Đuôi ngân của bài trước được giữ (không cắt). Trang sheet chuyển ngay lúc hết bài.

**Máy thành viên khi đang Live chỉ để theo dõi**: không chạm vào ô nhịp để tua, không bật/tắt hay đổi tempo metronome, không chuyển bài hay chuyển tab được. Vẫn chỉnh được những thứ chỉ ảnh hưởng máy mình: phóng to, sheet nền tối, ghi chú, bật/tắt tiếng, kiểu click (×2 ×3 ÷2 ÷3). Muốn thoát thì vào tab Live → Rời.

**Chia click**: ×2 (móc đơn), ×3 (chùm ba), ÷2, ÷3. Bài 6/8 và 12/8 tính BPM theo nốt móc đơn, nên ÷3 cho click theo nốt đen chấm (phách 1 · 4 · 7 · 10).

**Cập nhật app trên Mac**: khi có bản mới, góc trên Admin hiện nút vàng **⬆ Có bản mới — cập nhật**. Bấm vào là Admin tự tải bản mới và tự khởi động lại; thư viện bạn đang sửa được giữ nguyên. Mở bằng **BandRoom Admin.command** cũng tự lấy bản mới trước khi chạy.

**Phím tắt trên trang bài (Mac)**: Space = ▶/■ · ← → = bài trước/sau trong setlist. Khi là Leader, các phím này điều khiển cả band.

**Nghỉ tự do trong setlist** (đoạn nghỉ để 0 ô, ví dụ "Nghỉ 15 phút"): hết bài trước thì chuỗi dừng lại, cả band được đưa sẵn sang trang bài sau và chờ Leader bấm ▶. Đoạn nghỉ có số ô thì vẫn đếm và tự vào như cũ.

**Xuất chord chart sang sheet**: trong Admin, mục *Cấu trúc & hợp âm* → **🎼 Xuất sang sheet**, chọn số ô đếm vào ở đầu sheet. App tạo bản nhạc dạng lead sheet: mỗi phách một nốt gạch (/), chia nhỏ tới 0,25 phách khi hợp âm đổi giữa phách, tên hợp âm phía trên, tên đoạn, đổi nhịp và đổi tempo ghi trên khuông. Bản này mở ngay trong trình soạn nhạc (giống MuseScore) để sửa tiếp, rồi **Lưu vào bài**.

**Thành viên chọn xem Hợp âm hoặc Sheet**: trên trang bài có nút **Hợp âm | Sheet** (khi bài có cả hai). Thanh chạy chạy theo ô trên cả hai kiểu, khi tập lẫn khi Live, kể cả các ô đếm vào ở đầu sheet.

**Mời người soạn bài**: Admin → khung **Mời người soạn bài** → **Bật chia sẻ**. App tạo link có mã riêng:
- *Cùng Wi-Fi với Mac*: dùng được ngay.
- *Qua internet*: bấm **Tạo link qua internet** (cần cài một lần: `brew install cloudflared`). Link chỉ chạy khi Mac đang mở Admin.
Người có link chỉ được **tạo bài, sửa thông tin và hợp âm** (kèm metronome để kiểm tra). Họ không xoá, không publish, không xuất PDF/sheet, không sửa sheet, không tải file lên, không thấy setlist, backing hay Live. Server cũng tự chặn các thao tác đó, không chỉ ẩn nút. **Đổi link** thì link cũ hết hiệu lực; **Tắt chia sẻ** thì không ai vào được nữa. Nhiều người sửa cùng lúc thì bài nào sửa sau cùng được giữ; Admin thấy bài mới của họ trong vòng vài giây. Bạn vẫn là người bấm **Publish**.

Từ bản này, trang Admin chỉ mở được trên chính Mac hoặc bằng link mời. Trước đây ai cùng Wi-Fi cũng mở được.

## 5. Giới hạn cần biết

- **Dung lượng**: GitHub Pages giới hạn site khoảng 1 GB. Với AAC 128k mono, mỗi bài 6 stem dài 4 phút nặng khoảng 25 MB, tức chứa được **khoảng 35–40 bài**. Muốn nhiều hơn thì để `content/` trên Cloudflare R2 (miễn phí 10 GB) và sửa `public/config.js` → `contentBase`.
- **Riêng tư**: GitHub Pages là public, ai có link đều mở được. Nếu sheet/stems cần kín thì deploy `public/` lên Cloudflare Pages và bật Cloudflare Access (đăng nhập bằng email, miễn phí tới 50 người).
- **iPhone**: phải "Thêm vào MH chính" thì iOS mới giữ dữ liệu offline lâu dài. App đã xử lý để stems vẫn phát khi gạt công tắc im lặng (iOS 16.4+).
- Nếu một máy cũ bị tải lại trang khi phát stems: vào Cài đặt và bật **Tiết kiệm RAM**.

## 6. Cấu trúc

```
public/                 ← app thành viên (deploy lên Pages)
  index.html, app.css, sw.js, manifest.webmanifest, config.js
  js/app.js             giao diện + router
  js/audio.js           engine Web Audio: phát stems khớp mẫu, click, loop, metronome
  js/sync.js            đồng bộ offline: mục lục + chi tiết bài (IndexedDB), sheet/stems (Cache Storage), so sánh hash
  js/sheet.js           hiển thị PNG/JPG + PDF (pdf.js vendored)
  content/index.json    mục lục nhẹ: mọi bài (tên, key, BPM, thời lượng, hash) + setlist + danh sách file — app tải cái này
  content/songs/<id>/song.json   chi tiết từng bài (hợp âm, lời…) — app chỉ tải bài nào đổi hash
  content/library.json  toàn bộ thư viện: nơi Admin lưu, và cho app bản cũ (trước khi tách)
  content/songs/<id>/sheets|stems/
admin/                  ← công cụ admin chạy local (Node, không cần cài thêm gì)
tools/library.mjs       `npm run rebuild`: tính lại hash + index.json nếu bạn sửa file bằng tay
tools/gen-test-library.mjs, perf-test.py, smoke-test.py   thử tải với thư viện lớn (KHÔNG commit dữ liệu tạo ra)
```

Thư viện lớn (hàng nghìn bài): app thành viên tải `index.json` (~0,7 MB cho 3000 bài, nén còn ~100 KB), rồi tải chi tiết
bài trong các setlist sắp diễn + bài mở gần đây ngay khi đồng bộ, phần còn lại tải dần trong nền (vài bài một lúc) để
dùng offline được hết. Lần sau chỉ tải những bài có hash đổi.

Nội dung demo (Demo Ballad, Demo Rock, 3 setlist) có thể xoá trong Admin.

Khi sửa code app: đổi `VERSION` trong `public/sw.js` để máy thành viên hiện thông báo "Có bản cập nhật app".
