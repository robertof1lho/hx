// Funções de cliente das APIs do painel (vms, proxies, sessões), no estilo de client.go.
package main

import "net/url"

// Vms lê `GET /api/vms`.
func (c *Client) Vms() ([]VmSummary, error) {
	var out []VmSummary
	if err := c.get("/api/vms", &out); err != nil {
		return nil, err
	}
	return out, nil
}

// Vm lê `GET /api/vms/:name`.
func (c *Client) Vm(name string) (VmDetail, error) {
	var out VmDetail
	if err := c.get("/api/vms/"+url.PathEscape(name), &out); err != nil {
		return VmDetail{}, err
	}
	return out, nil
}

// VmSeries lê `GET /api/vms/:name/series`.
func (c *Client) VmSeries(name string) (VmSeries, error) {
	var out VmSeries
	if err := c.get("/api/vms/"+url.PathEscape(name)+"/series", &out); err != nil {
		return VmSeries{}, err
	}
	return out, nil
}

// Proxies lê `GET /api/proxies`.
func (c *Client) Proxies() ([]ProxySummary, error) {
	var out []ProxySummary
	if err := c.get("/api/proxies", &out); err != nil {
		return nil, err
	}
	return out, nil
}

// Proxy lê `GET /api/proxies/:name`.
func (c *Client) Proxy(name string) (ProxyDetail, error) {
	var out ProxyDetail
	if err := c.get("/api/proxies/"+url.PathEscape(name), &out); err != nil {
		return ProxyDetail{}, err
	}
	return out, nil
}

// ProxySeries lê `GET /api/proxies/:name/series`.
func (c *Client) ProxySeries(name string) (ProxySeries, error) {
	var out ProxySeries
	if err := c.get("/api/proxies/"+url.PathEscape(name)+"/series", &out); err != nil {
		return ProxySeries{}, err
	}
	return out, nil
}

// Sessions lê `GET /api/sessions`.
func (c *Client) Sessions() (SessionsResponse, error) {
	var out SessionsResponse
	if err := c.get("/api/sessions", &out); err != nil {
		return SessionsResponse{}, err
	}
	return out, nil
}

// SessionsSeries lê `GET /api/sessions/series`.
func (c *Client) SessionsSeries() (SessionsSeries, error) {
	var out SessionsSeries
	if err := c.get("/api/sessions/series", &out); err != nil {
		return SessionsSeries{}, err
	}
	return out, nil
}

// Local lê `GET /api/local` (serviços desta máquina e a saúde do banco do ai-memory).
func (c *Client) Local() (LocalSnapshot, error) {
	var out LocalSnapshot
	if err := c.get("/api/local", &out); err != nil {
		return LocalSnapshot{}, err
	}
	return out, nil
}
