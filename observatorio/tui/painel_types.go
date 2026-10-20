// Tipos das respostas de /api/vms, /api/proxies e /api/sessions (painel btop, F5b).
// Os campos seguem o JSON do servidor (src/vms, src/proxy, src/sessions); `*T` = pode vir `null`.
// Os testes decodificam tui/testdata/painel-*.json com DisallowUnknownFields.
package main

// ---------- VMs ----------

type VmRecursos struct {
	CPUPct        *float64 `json:"cpuPct"`
	MemTotal      *float64 `json:"memTotal"`
	MemDisponivel *float64 `json:"memDisponivel"`
	Load1         *float64 `json:"load1"`
	DiscoPct      *float64 `json:"discoPct"`
	Uptime        *float64 `json:"uptime"`
}

// Contagem por estado (projetos e contêineres).
type Contagem struct {
	Total     int            `json:"total"`
	PorEstado map[string]int `json:"porEstado"`
}

// VmSummary é um item de `GET /api/vms`. Estado: ok | degradada | inacessível | erro de autenticação.
type VmSummary struct {
	Name        string     `json:"name"`
	Estado      string     `json:"estado"`
	Motivo      string     `json:"motivo"`
	Recursos    VmRecursos `json:"recursos"`
	Projetos    Contagem   `json:"projetos"`
	Conteineres Contagem   `json:"conteineres"`
	ColetadoEm  string     `json:"coletadoEm"`
}

type VmService struct {
	Name        string   `json:"name"`
	LoadState   *string  `json:"loadState"`
	Active      string   `json:"active"`
	Sub         string   `json:"sub"`
	Since       *string  `json:"since"`
	Restarts    *int     `json:"restarts"`
	MemoryBytes *float64 `json:"memoryBytes"`
	CPUNs       *float64 `json:"cpuNs"`
	CPUSeconds  *float64 `json:"cpuSeconds"`
	Dir         *string  `json:"dir"`
	MainPid     *int     `json:"mainPid"`
}

type VmPort struct {
	Address string  `json:"address"`
	Port    int     `json:"port"`
	Process *string `json:"process"`
	Pid     *int    `json:"pid"`
}

type VmCommit struct {
	Hash    string `json:"hash"`
	Date    string `json:"date"`
	Subject string `json:"subject"`
}

type VmProject struct {
	Name    string     `json:"name"`
	Service string     `json:"service"`
	Unit    *VmService `json:"unit"`
	Pid     *int       `json:"pid"`
	Ports   []VmPort   `json:"ports"`
	Log     []string   `json:"log"`
	Commit  *VmCommit  `json:"commit"`
	Health  *int       `json:"health"`
	Estado  string     `json:"estado"`
	Motivo  string     `json:"motivo"`
}

type VmContainer struct {
	Name     string   `json:"name"`
	Image    string   `json:"image"`
	State    string   `json:"state"`
	Health   string   `json:"health"` // healthy | unhealthy | starting | none
	Status   string   `json:"status"`
	CPUPct   *float64 `json:"cpuPct"`
	MemBytes *float64 `json:"memBytes"`
	MemPct   *float64 `json:"memPct"`
	RxBytes  *float64 `json:"rxBytes"`
	TxBytes  *float64 `json:"txBytes"`
	Project  *string  `json:"project"`
}

type VmLoad struct {
	L1  float64 `json:"l1"`
	L5  float64 `json:"l5"`
	L15 float64 `json:"l15"`
}

type VmMem struct {
	Total     float64 `json:"total"`
	Available float64 `json:"available"`
}

type VmSwap struct {
	Total float64 `json:"total"`
	Free  float64 `json:"free"`
}

type VmDisk struct {
	Total float64 `json:"total"`
	Used  float64 `json:"used"`
	Pct   float64 `json:"pct"`
}

type VmCPUCounters struct {
	Total  float64 `json:"total"`
	Idle   float64 `json:"idle"`
	Iowait float64 `json:"iowait"`
}

type VmNet struct {
	Rx float64 `json:"rx"`
	Tx float64 `json:"tx"`
}

type VmSnapshot struct {
	Host         *string          `json:"host"`
	Arch         *string          `json:"arch"`
	Cores        *int             `json:"cores"`
	Load         *VmLoad          `json:"load"`
	Mem          *VmMem           `json:"mem"`
	Swap         *VmSwap          `json:"swap"`
	UptimeS      *float64         `json:"uptimeS"`
	Disk         *VmDisk          `json:"disk"`
	RunningUnits []string         `json:"runningUnits"`
	Services     []VmService      `json:"services"`
	Ports        []VmPort         `json:"ports"`
	Projects     []VmProject      `json:"projects"`
	Containers   []VmContainer    `json:"containers"`
	CPU          *VmCPUCounters   `json:"cpu"`
	Net          map[string]VmNet `json:"net"`
}

// VmDetail é `GET /api/vms/:name` (resumo + snapshot; snapshot=null se a VM não respondeu).
type VmDetail struct {
	VmSummary
	Snapshot *VmSnapshot `json:"snapshot"`
}

type VmContainerSeries struct {
	CPU []*float64 `json:"cpu"`
	Mem []*float64 `json:"mem"`
}

// VmSeries é `GET /api/vms/:name/series` (t em ms; null = sem amostra, ex.: 1ª coleta sem taxa).
type VmSeries struct {
	T          []int64                      `json:"t"`
	CPU        []*float64                   `json:"cpu"`
	Mem        []*float64                   `json:"mem"` // bytes usados
	Load1      []*float64                   `json:"load1"`
	Rx         []*float64                   `json:"rx"` // bytes/s
	Tx         []*float64                   `json:"tx"`
	Containers map[string]VmContainerSeries `json:"containers"`
}

// ---------- Proxies ----------

type ProxyProvedor struct {
	Provedor      string `json:"provedor"`
	Contas        int    `json:"contas"`
	Indisponiveis int    `json:"indisponiveis"`
}

// ProxySummary é um item de `GET /api/proxies`.
// Estado: ok | degradado | fora | chave recusada | sem chave.
type ProxySummary struct {
	Name       string          `json:"name"`
	Estado     string          `json:"estado"`
	Motivo     string          `json:"motivo"`
	ReqPorMin  float64         `json:"reqPorMin"`
	P95Ms      *float64        `json:"p95Ms"`
	ErroPct    *float64        `json:"erroPct"`
	Provedores []ProxyProvedor `json:"provedores"`
	Shim       *ProxyShim      `json:"shim"` // nil: não sondado (proxy de VM sem shim_url)
	ColetadoEm string          `json:"coletadoEm"`
}

// ProxyShim é o shim do hx (`hx shim serve`, ADR-0046) ao lado do proxy. Estado: ok | fora.
type ProxyShim struct {
	Estado string `json:"estado"`
	Porta  int    `json:"porta"`
	Motivo string `json:"motivo"`
}

// ProxyContasArquivo: contas de um provedor do hx contadas pelos nomes do auth-dir (sem chave
// de gerência: nem estado nem uso).
type ProxyContasArquivo struct {
	Provedor string `json:"provedor"` // openai | claude | gemini (provedor do hx proxy login)
	Prefixo  string `json:"prefixo"`
	Contas   int    `json:"contas"`
}

// ProxyLoginVencido: provedor com login vencido e o comando que resolve.
type ProxyLoginVencido struct {
	Provedor string `json:"provedor"`
	Comando  string `json:"comando"`
	Origem   string `json:"origem"` // conta | log
}

type ProxyRota struct {
	Total     int     `json:"total"`
	ReqPorMin float64 `json:"reqPorMin"`
}

type ProxyLatencia struct {
	N   int      `json:"n"`
	P50 *float64 `json:"p50"`
	P95 *float64 `json:"p95"`
	Max *float64 `json:"max"`
}

type ProxyJanela struct {
	JanelaMin      int                  `json:"janelaMin"`
	Total          int                  `json:"total"`
	ReqPorMin      float64              `json:"reqPorMin"`
	PorRota        map[string]ProxyRota `json:"porRota"`
	Geracao        ProxyLatencia        `json:"geracao"`
	Rapidas        ProxyLatencia        `json:"rapidas"`
	Status         map[string]int       `json:"status"` // 2xx, 4xx, 5xx, 499, outros
	ErroPct        *float64             `json:"erroPct"`
	Geracao4xxPct  *float64             `json:"geracao4xxPct"`
	FalhasUpstream int                  `json:"falhasUpstream"`
}

type ProxyContaPonto struct {
	Janela  string `json:"janela"`
	Success int    `json:"success"`
	Failed  int    `json:"failed"`
}

type ProxyConta struct {
	Conta           string            `json:"conta"` // pseudônimo, ex.: claude#a1b2…
	Provedor        string            `json:"provedor"`
	Status          string            `json:"status"`
	Mensagem        string            `json:"mensagem"`
	Desativada      bool              `json:"desativada"`
	Indisponivel    bool              `json:"indisponivel"`
	Success         int               `json:"success"`
	Failed          int               `json:"failed"`
	Serie           []ProxyContaPonto `json:"serie"`
	UltimaRenovacao *string           `json:"ultimaRenovacao"`
	LoginVencido    bool              `json:"loginVencido"`
	LoginProvedor   string            `json:"loginProvedor"` // provedor do hx proxy login; "" se não houver
}

type ProxyPercentis struct {
	N   int      `json:"n"`
	P50 *float64 `json:"p50"`
	P95 *float64 `json:"p95"`
}

type ProxyModelo struct {
	Provedor         string         `json:"provedor"`
	Modelo           string         `json:"modelo"`
	Chamadas         int            `json:"chamadas"`
	Falhas           int            `json:"falhas"`
	TokensEntrada    float64        `json:"tokensEntrada"`
	TokensSaida      float64        `json:"tokensSaida"`
	TokensCache      float64        `json:"tokensCache"`
	TokensPorSegundo ProxyPercentis `json:"tokensPorSegundo"`
	LatenciaMs       struct {
		P50 *float64 `json:"p50"`
		P95 *float64 `json:"p95"`
	} `json:"latenciaMs"`
}

type ProxyFalha struct {
	T          int64   `json:"t"`
	Provider   string  `json:"provider"`
	Model      string  `json:"model"`
	DurationMs float64 `json:"durationMs"`
	Erro       string  `json:"erro"`
}

// ProxyDetail é `GET /api/proxies/:name`. Janelas: 1, 5 e 60 min.
type ProxyDetail struct {
	ProxySummary
	Janelas        []ProxyJanela        `json:"janelas"`
	Contas         []ProxyConta         `json:"contas"`
	Modelos        []ProxyModelo        `json:"modelos"`
	FalhasUpstream []ProxyFalha         `json:"falhasUpstream"`
	ContasArquivos []ProxyContasArquivo `json:"contasArquivos"`
	LoginsVencidos []ProxyLoginVencido  `json:"loginsVencidos"`
}

// ProxySeries é `GET /api/proxies/:name/series`: 60 pontos (1 por minuto), vetores de mesmo tamanho.
type ProxySeries struct {
	T                []int64               `json:"t"`
	ReqPorMin        []*float64            `json:"reqPorMin"`
	P95Ms            []*float64            `json:"p95Ms"`
	Erros            []*float64            `json:"erros"`
	TokensPorSegundo map[string][]*float64 `json:"tokensPorSegundo"` // por provedor
}

// ---------- Sessões ----------

type SessTokens struct {
	Entrada      float64 `json:"entrada"`
	Saida        float64 `json:"saida"`
	CacheLeitura float64 `json:"cacheLeitura"`
	CacheCriacao float64 `json:"cacheCriacao"`
}

type SessRecursos struct {
	CPUPct    *float64 `json:"cpuPct"`
	MemMb     *float64 `json:"memMb"`
	MemPicoMb *float64 `json:"memPicoMb"`
	MemMaxMb  *float64 `json:"memMaxMb"`
	Processos *int     `json:"processos"`
	Fonte     string   `json:"fonte"` // cgroup | proc
}

// Sessao une os dois tipos: hx (Tarefa, Usd) e claude (Titulo, UsdEquivalente); Tipo diz qual.
type Sessao struct {
	Tipo            string        `json:"tipo"`
	ID              string        `json:"id"`
	Projeto         *string       `json:"projeto"`
	Worktree        *string       `json:"worktree"`
	Branch          *string       `json:"branch"`
	Modelos         []string      `json:"modelos"`
	Inicio          *string       `json:"inicio"`
	InicioSessao    *string       `json:"inicioSessao"`
	ModelosSemPreco []string      `json:"modelosSemPreco"`
	UltimaAtividade *string       `json:"ultimaAtividade"`
	DuracaoS        float64       `json:"duracaoS"`
	Tokens          SessTokens    `json:"tokens"`
	TokensPorMin    float64       `json:"tokensPorMin"`
	Recursos        *SessRecursos `json:"recursos"`
	RecursosMotivo  string        `json:"recursosMotivo"`
	Tarefa          string        `json:"tarefa"` // hx
	// Name: nome curto do run (`run_named` ou derivado da tarefa); o painel mostra "projeto · nome".
	Name string  `json:"name"` // hx
	Usd  float64 `json:"usd"`  // hx
	// Stage: etapa atual do run (`▶ etapa (agente)`); nil com o run pausado e nas sessões cc.
	Stage *RunStage `json:"stage"` // hx
	// Phases/PhaseOk: fases concluídas e o ok de cada uma (mini-trilho); Paused: `hx pause`.
	Phases         []string `json:"phases"`         // hx
	PhaseOk        []bool   `json:"phaseOk"`        // hx
	Paused         bool     `json:"paused"`         // hx
	Titulo         string   `json:"titulo"`         // claude
	UsdEquivalente *float64 `json:"usdEquivalente"` // claude (null = modelo sem preço)
}

type SessMaquina struct {
	Nucleos    *int     `json:"nucleos"`
	CPUPct     *float64 `json:"cpuPct"`
	MemTotalMb *float64 `json:"memTotalMb"`
	MemUsadaMb *float64 `json:"memUsadaMb"`
	Load1      *float64 `json:"load1"`
}

type SessTotal struct {
	Ativas       int        `json:"ativas"`
	Hx           int        `json:"hx"`
	Claude       int        `json:"claude"`
	TokensPorMin float64    `json:"tokensPorMin"`
	Tokens       SessTokens `json:"tokens"`
	Usd          float64    `json:"usd"`
	CPUPct       *float64   `json:"cpuPct"`
	MemMb        *float64   `json:"memMb"`
	Processos    int        `json:"processos"`
}

// SessionsResponse é `GET /api/sessions`.
type SessionsResponse struct {
	ColetadoEm string      `json:"coletadoEm"`
	Maquina    SessMaquina `json:"maquina"`
	Total      SessTotal   `json:"total"`
	Sessoes    []Sessao    `json:"sessoes"`
}

type SessPorSessao struct {
	TokensPorMin float64  `json:"tokensPorMin"`
	CPUPct       *float64 `json:"cpuPct"`
	MemMb        *float64 `json:"memMb"`
}

type SessPonto struct {
	T            int64                    `json:"t"`
	Ativas       int                      `json:"ativas"`
	TokensPorMin float64                  `json:"tokensPorMin"`
	UsdPorMin    float64                  `json:"usdPorMin"`
	CPUPct       *float64                 `json:"cpuPct"`
	MemMb        *float64                 `json:"memMb"`
	PorSessao    map[string]SessPorSessao `json:"porSessao"`
}

// SessionsSeries é `GET /api/sessions/series` (até 360 pontos, últimos 60 min).
type SessionsSeries struct {
	Pontos []SessPonto `json:"pontos"`
}

// --- GET /api/local: serviços desta máquina (systemd --user) e o banco do ai-memory ---------

type LocalUnit struct {
	Name      string     `json:"name"`
	Instalado bool       `json:"instalado"`
	Service   *VmService `json:"service"`
	CPUPct    *float64   `json:"cpuPct"`
	Health    *int       `json:"health"`
	Legado    *string    `json:"legado"`
	Estado    string     `json:"estado"`
	Motivo    string     `json:"motivo"`
	Log       []string   `json:"log"`
}

type MemoriaSaude struct {
	DbBytes        float64  `json:"dbBytes"`
	WalBytes       float64  `json:"walBytes"`
	Observacoes    int      `json:"observacoes"`
	PostToolUsePct *float64 `json:"postToolUsePct"`
	Alerta         bool     `json:"alerta"`
	Motivos        []string `json:"motivos"`
}

type LocalSnapshot struct {
	ColetadoEm string        `json:"coletadoEm"`
	Erro       *string       `json:"erro"`
	Units      []LocalUnit   `json:"units"`
	Memoria    *MemoriaSaude `json:"memoria"`
}
