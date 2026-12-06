package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"math"
	"math/rand/v2"
	"os"
	"runtime"
	"strconv"
	"time"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"
	"github.com/xingkaixin/mygo-native-ui/ui/scatter"
)

var clusters = []string{"CD4 T", "CD8 T", "B cells", "Monocytes", "NK cells", "Dendritic", "Platelets", "Other"}

// The 100k set is an exact prefix of the 1M set. All points have a barcode.
// These are synthetic coordinates, not a biological analysis result.
func makePoints(n int) []scatter.Point {
	r := rand.New(rand.NewPCG(2026, 1204))
	centers := [][2]float64{{0, 0}, {-6, 4}, {5, 4}, {-5, -4}, {5, -4}, {0, 7}, {8, 0}, {-8, 0}}
	points := make([]scatter.Point, n)
	for i := range points {
		k := r.IntN(len(centers))
		angle := float64(k) * 0.41
		a, b := r.NormFloat64()*1.05, r.NormFloat64()*0.47
		points[i] = scatter.Point{
			X:        centers[k][0] + a*math.Cos(angle) - b*math.Sin(angle),
			Y:        centers[k][1] + a*math.Sin(angle) + b*math.Cos(angle),
			Category: k, Label: "CELL-" + strconv.Itoa(1_000_000+i),
		}
	}
	return points
}

type app struct {
	points       []scatter.Point
	plot         scatter.State
	colored      bool
	generationMS float64
	memory       memorySnapshot
	statsPath    string
	selected     int
}

func (a *app) load(n int) {
	start := time.Now()
	a.points = makePoints(n)
	a.plot = scatter.State{}
	a.selected = 0
	a.generationMS = float64(time.Since(start).Microseconds()) / 1000
	a.refreshMemory()
}

func (a *app) refreshMemory() {
	a.memory = memoryNow()
	if a.statsPath != "" {
		value := map[string]any{"points": len(a.points), "generation_ms": a.generationMS, "memory": a.memory, "timestamp": time.Now().Format(time.RFC3339Nano), "go": runtime.Version(), "gomaxprocs": runtime.GOMAXPROCS(0), "selected": a.selected}
		if data, err := json.MarshalIndent(value, "", "  "); err == nil {
			_ = os.WriteFile(a.statsPath, data, 0644)
		}
	}
}

func (a *app) view(c *ui.Context) {
	t := c.Theme()
	ui.Column(c).Fill().Background(t.Background).Padding(24).Gap(16).Children(func() {
		ui.Row(c).AlignItems(ui.Center).Gap(12).Children(func() {
			ui.Column(c).Grow(1).Gap(4).Children(func() {
				ui.Text(c, "散点性能实验室").FontSize(25).Bold()
				ui.Text(c, "MyGo 原生窗口 · 原版 scatter · 合成细胞数据").TextColor(t.TextMuted).FontSize(12)
			})
			if ui.Button(c, "10 万点").Key("size-100k").Disabled(len(a.points) == 100_000).Clicked() {
				a.load(100_000)
			}
			if ui.Button(c, "100 万点").Key("size-1m").Disabled(len(a.points) == 1_000_000).Clicked() {
				a.load(1_000_000)
			}
			if ui.Button(c, "适应画布").Key("fit").Clicked() {
				a.plot = scatter.State{}
			}
		})
		ui.Row(c).Grow(1).AlignSelf(ui.Stretch).Gap(24).Children(func() {
			ui.Column(c).Grow(1).Shrink(1).AlignSelf(ui.Stretch).Gap(8).Children(func() {
				ui.Row(c).AlignItems(ui.Center).Gap(10).Children(func() {
					ui.Text(c, fmt.Sprintf("%s 个细胞", grouped(len(a.points)))).Bold().FontFeatures("tnum").Grow(1)
					ui.Text(c, "按分群着色").FontSize(12).TextColor(t.TextMuted)
					c.Key("color")
					ui.Switch(c, &a.colored).Label("按分群着色")
				})
				ui.Column(c).Grow(1).AlignSelf(ui.Stretch).MinHeight(420).Children(func() {
					var names []string
					if a.colored {
						names = clusters
					}
					ev := scatter.View(c, &a.plot, "UMAP 1", "UMAP 2", names, a.points)
					a.selected = len(ev.Selected())
				})
			})
			ui.Column(c).Width(220).AlignSelf(ui.Stretch).Gap(11).Children(func() {
				ui.Text(c, "内存快照").Bold().FontSize(15)
				metric(c, "进程工作集", mib(a.memory.WorkingSetBytes))
				metric(c, "进程私有提交", mib(a.memory.PrivateBytes))
				metric(c, "Go 堆已分配", mib(a.memory.HeapAllocBytes))
				metric(c, "Go 堆系统保留", mib(a.memory.HeapSysBytes))
				if ui.Button(c, "刷新内存").Key("memory").Clicked() {
					a.refreshMemory()
				}
				ui.Text(c, "快照由按钮更新，避免定时刷新干扰基准测试。GPU 显存未单独计入。").TextColor(t.TextMuted).FontSize(12)
				ui.Text(c, "交互方式").Bold().FontSize(15)
				ui.Text(c, "Hover  查看最近细胞\n中键拖动  平移\n滚轮  围绕鼠标缩放\n左键拖动  框选\nAlt + 拖动  套索\nShift + 拖动  追加选择\nEsc  清除选择").FontSize(12).TextColor(t.TextMuted)
				ui.Text(c, fmt.Sprintf("生成 %.1f ms\nGOMAXPROCS %d\n%s", a.generationMS, runtime.GOMAXPROCS(0), runtime.Version())).FontSize(12).TextColor(t.TextMuted)
				ui.Box(c).Grow(1)
				ui.Text(c, "测量说明").Bold()
				ui.Text(c, "保留全部点位，无抽样。散点在 CPU 并行光栅化并缓存，窗口由 MyGo 呈现。Hover 使用组件自带空间索引。").FontSize(12).TextColor(t.TextMuted)
			})
		})
		ui.Text(c, "测试数据仅用于性能验证；100 万点数据的前 10 万点与小数据集一致。").FontSize(11).TextColor(t.TextMuted)
	})
}

func metric(c *ui.Context, label, value string) {
	t := c.Theme()
	ui.Column(c).Gap(3).Children(func() {
		ui.Text(c, label).FontSize(12).TextColor(t.TextMuted)
		ui.Text(c, value).FontSize(18).FontFeatures("tnum")
	})
}
func mib(n uint64) string {
	if n == 0 {
		return "—"
	}
	return fmt.Sprintf("%.1f MiB", float64(n)/(1024*1024))
}
func grouped(n int) string {
	s := strconv.Itoa(n)
	for i := len(s) - 3; i > 0; i -= 3 {
		s = s[:i] + "," + s[i:]
	}
	return s
}

func main() {
	count := flag.Int("points", 100_000, "synthetic point count (0, 100000 or 1000000)")
	width := flag.Int("width", 1280, "window width in DIPs")
	height := flag.Int("height", 820, "window height in DIPs")
	stats := flag.String("stats-file", "", "write a memory snapshot here when refreshed")
	top := flag.Bool("benchmark", false, "keep the test window visible above other apps")
	flag.Parse()
	if *count != 0 && *count != 100_000 && *count != 1_000_000 {
		log.Fatal("points must be 0, 100000 or 1000000")
	}
	a := &app{colored: true, statsPath: *stats}
	a.load(*count)
	mygo.App.WhenReady(func() {
		w := mygo.NewWindow(mygo.WindowOptions{Title: "MyGo Scatter Lab", Width: *width, Height: *height, AlwaysOnTop: *top, Content: ui.View(a.view)})
		w.Focus()
	})
	if err := mygo.App.Run(); err != nil {
		log.Fatal(err)
	}
}
