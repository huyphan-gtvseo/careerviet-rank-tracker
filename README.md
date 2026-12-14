# CareerViet vs Đối thủ — SpySERP Rank Monitor

Dashboard tĩnh theo dõi ranking 8 bộ keyword CareerViet và 3 đối thủ (TopCV, VietnamWorks, Vieclam24h), lấy thẳng từ SpySERP API, host trên GitHub Pages. Giao diện dựa theo `vuphong-ai/careerviet-rank-tracker`, có thêm phần so sánh đối thủ.

## Data lấy từ đâu

- `build_hosted_data.py` gọi SpySERP API (`projects`, `projectData`, `projectSchedules`, `statistic`) và ghi `public/data/rankings.json`.
- Mỗi bộ là 1 dự án SpySERP. Đối thủ là domain khai trong dự án đó. Dự án nào chưa khai domain thì dashboard hiện «Chưa khai».
- Vị trí đối thủ lấy cùng lượt quét và cùng search engine với CRV ở từng mốc. Riêng 1.3 và 1.4 đo trên Google desktop, các bộ còn lại đo trên mobile.
- Độ sâu theo dõi là Top 50. Vị trí ngoài Top 50 ghi là 101.
- ⚠ = mốc có domain mà tỉ lệ KW trong Top 50 thấp hơn trung vị của bộ từ 15 điểm % trở lên. Dashboard không tự kết luận đây là lỗi quét. Nút «Tuần gần nhất» bỏ qua mốc có từ 2 domain trở lên cùng bị cảnh báo.

| Bộ | SpySERP project | Thiết bị | Đối thủ đã khai |
|---|---|---|---|
| 1.1 Job × Hub | 255675 | Mobile | TopCV, VNW, VL24h |
| 1.2 Job × Title / Ngành | 255674 | Mobile | TopCV, VNW, VL24h |
| 1.3 Job × Location | 255658 | Desktop | TopCV, VNW, VL24h |
| 1.4 Job × Title × Location | 255663 | Desktop | TopCV, VNW, VL24h |
| 1.5 Job × Company | 255671 | Mobile | TopCV, VNW, VL24h |
| 1.6 Job × Work mode | 255673 | Mobile | TopCV, VL24h |
| 2. Blog | 248493 | Mobile | TopCV |
| 3. Tool / Tạo CV | 253381 | Mobile | TopCV, VNW, VL24h |

## Địa chỉ

- Cloudflare Pages: https://careerviet-tracker-ranking.pages.dev/ (project `careerviet-tracker-ranking`, nối repo này, nhánh `main`, thư mục `public`, không có build command). Mỗi commit lên `main` thì Cloudflare tự deploy lại, kể cả commit data của workflow.
- GitHub Pages: https://huyphan-gtvseo.github.io/careerviet-rank-tracker/ (chạy song song).
- `public/_headers`: header `X-Robots-Tag: noindex` cho bản Cloudflare, data không cache.

## Tự cập nhật

Workflow `.github/workflows/sync-rankings.yml` chạy lúc 08:30 và 14:30 (giờ Việt Nam), sau lượt quét tự động 07:00 của SpySERP. Workflow kéo data mới, commit `public/data/`, rồi deploy lên Pages. Muốn chạy ngay thì vào tab Actions, chọn workflow này và bấm Run workflow.

Token SpySERP nằm trong secret `SPYSERP_API_KEY` của repo. Không ghi token vào code.

## Chạy trên máy

```bash
export SPYSERP_API_KEY=...        # PowerShell: $env:SPYSERP_API_KEY="..."
pip install -r requirements.txt
python build_hosted_data.py
python -m http.server 8780 --directory public
```

`metadata_seed.json` chứa Volume, URL Target, Ngành, Khu vực, xuất từ bộ keyword trên Google Sheet. Keyword mới chưa có trong file này sẽ hiện Volume 0.

## Đối chiếu với Sheet

- `set_membership.json` (tạo bằng `tools/build_metadata_seed.py`): keyword thuộc bộ nào theo Sheet. Job listing theo cột Intent bộ tổng, Blog và Tool theo tab «2. Bộ KW - Blog», «3. Bộ KW - Tool».
- Dashboard không hiện KW có trên SpySERP nhưng không còn trên Sheet. KW nằm ở dự án của bộ khác thì hiện ở đúng bộ theo Intent, ghi «Quét ở dự án …». Nếu bộ đúng đã có KW đó thì bỏ bản trùng.
- KW có trên Sheet mà chưa có trên SpySERP thì chưa hiện, vì chưa có ranking.

## Keyword bổ sung từ bộ Ưu tiên

- `extra_keywords.json`: keyword bộ tổng có nhãn «Thêm mới 14/12» (87 KW của bộ Ưu tiên chưa có ở dự án bộ con). Builder lấy ranking của các KW này ở dự án SpySERP Ưu tiên (247696) và gộp vào đúng bộ theo Intent bộ tổng. Bảng chi tiết ghi «Quét tới dd/mm · bộ Ưu tiên», chưa có số đối thủ.
- Dự án 247696 đang tắt quét tự động (lượt cuối 03/12/2026). Muốn số mới thì bật lại lịch quét, hoặc thêm các KW này vào dự án SpySERP của bộ con.
- `metadata_seed.json` (Volume, URL Target, Ngành, Khu vực) và `extra_keywords.json` làm mới bằng `python tools/build_metadata_seed.py` trên máy có service account Google.

## Ngành nghề (tab «Ngành nghề»)

- `industry_seed.json`: keyword → ngành (taxonomy careerviet.vn) và danh sách 14 ngành ưu tiên, lấy từ tab «0. Bộ KW Joblisting - Tổng» (cột Ngành nghề, Nhóm ngành ưu tiên). Có 65 ngành: 59 ngành có keyword và 6 ngành trên careerviet.vn chưa có keyword.
- Khi bộ tổng đổi ngành hoặc thêm keyword, chạy lại trên máy có service account Google: `python tools/build_industry_seed.py`, rồi commit file này. GitHub Actions không cần quyền Google.
- Ngành chỉ gắn cho 3 bộ có intent ngành nghề: 1.2 Job × Title, 1.4 Job × Title × Location, 1.5 Job × Company (công ty thuộc ngành). Các bộ khác không tính vào tab này. Keyword thuộc nhiều ngành được tính vào từng ngành.
- Hàng chọn bộ nằm dưới 2 tab, xếp theo nhóm intent. Ở tab Ngành nghề hàng này chỉ còn 3 bộ trên.
- Tỉ trọng Top 3 = số KW Top 3 / số KW có số ở mốc đang chọn. Total volume = tổng volume các keyword của ngành.
